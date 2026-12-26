// On a card with answers a key answers: Space or Enter on a choice, its digit from anywhere on the card. A mouse takes the
// keyboard there as it comes down, before anything is pressed: slide off again, come down with another button, or press
// only the card's words, and nothing is given, but the words you go on typing are ("Take 2 of them").
// So a pointer doesn't bring the keyboard into such a card, unless its click picked something there, or it came to write
// there. Who was writing goes on writing, the caret where it was, also after an answer: one the host didn't take would be
// given again by the next space. Who had the keyboard on the card, or nowhere, has it on the card's panel after an answer:
// from there it goes on to what comes next, but no digit answers what's still there (`quiet`). So does a press on the
// words of a card that had the keyboard, whoever brought it there, unless a ring shows a key did.
// Tab, the arrows, a screen reader and what the page does by itself don't come this way.

/** Whatever holds answers, and the side chat's messages, which are sent on to the session. (A button that confirms says so itself: ConfirmButton.tsx.) */
const HOLDS = '.ask-panel, .ask-banner, .card-needs, section[aria-label="Notices"], .ns-trust, .up-next, .sidechat-log';
const FIELDS = 'textarea, select, [contenteditable="true"], input:not([type="checkbox"], [type="radio"])';
const CONTROLS = 'button, a[href], summary, input';
/** Picked in a form, where more keys may follow; it isn't sent. */
const PICKS = '[role="radio"], [role="checkbox"]';
/** Shows more, and may take the keyboard and give it back. */
const OPENS = '[aria-expanded], [aria-haspopup]';

const nowhere = (el: Element | null | undefined) => !el || el === document.body;
/** Where a press left the keyboard on a card, while it's there: its digits answer nothing. */
let quietly: Element | null = null;
/** Nor do they show there (styles.css). */
const hush = (el: Element | null): void => {
  if (el !== quietly) quietly?.removeAttribute('data-quiet');
  quietly = el;
  el?.setAttribute('data-quiet', '');
};
export const quiet = (el: EventTarget | null): boolean => !!el && el === quietly;
/** A pointer brought the keyboard to the card it's on, or gave its answer, and no Tab or arrow since: what's asked next is as quiet. */
let pointed = false;
/** Reply means the question, whoever had brought the keyboard there: its digits answer again. */
export const wakes = (): void => ((pointed = false), hush(null));
/** The panel asks something else now. */
export const asksAnew = (panel: Element | null): void => void (!pointed && panel?.contains(quietly) && hush(null));
/** The page puts the keyboard back on a card by itself: on its panel, from a choice that went, or on its title (rove.ts handTo). */
export const takesBack = (el: Element | null): void => void (pointed && el === document.activeElement && cardOf(el) && hush(el));
/** A press is taking the keyboard somewhere, this very moment. */
let taking = false;
export const leftByPress = (): boolean => taking;

const cardOf = (el: Element | null | undefined) => el?.closest(HOLDS) ?? null;
/** Whether the keyboard is on the card already, and not to write there. (The whole card: the Inbox's holds a panel.) */
const isOn = (card: Element | null, el: Element | null) => {
  if (!card || !el || el.matches(FIELDS)) return false;
  let all = card;
  for (let up = cardOf(card.parentElement); up; up = cardOf(up.parentElement)) all = up;
  return all.contains(el);
};

type Press = { on: HTMLElement | null; card: Element | null; had: Element | null; stays: boolean; /** `pointed`, before it. */ quiet: boolean; /** Where the keyboard was as the first key came after it. */ keyed?: Element | null };
/** The mouse's press on a card: on which of its controls, if any, and where the keyboard was. */
let press: Press | null = null;
let down = false;
/** The press just let go of, until it has given the keyboard back for the last time. */
let released: Press | null = null;
/** The button is down on a card's words, which takes the keyboard from what you write in: it comes back as you let go. */
export const pressingWords = (): boolean => down;

/** Whatever a press did after all, the keyboard is back where it was. */
function giveBack(p: Press): void {
  const at = document.activeElement;
  if (p.stays || at === p.had || isOn(p.card, p.had)) return;
  const inside = !nowhere(at) && !!cardOf(at) && !at!.matches(FIELDS);
  if (!inside && !(nowhere(at) && getSelection()?.isCollapsed !== false)) return;
  if (p.had instanceof HTMLElement && p.had.matches(FIELDS) && p.had.isConnected) p.had.focus({ preventScroll: true });
  else if (inside) (at as HTMLElement).blur();
}

let installed = false;
export function installPressAnswers(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  let finger = false;
  /** The choice a key brought the keyboard to: it had its ring as the press came. */
  let ringed: Element | null = null;

  // Before pointer.ts takes the ring away (main.tsx).
  window.addEventListener('pointerdown', (e) => {
    finger = e.pointerType === 'touch';
    const at = document.activeElement;
    ringed = at?.matches(CONTROLS) && at.matches(':focus-visible') && !at.hasAttribute('data-clicked') ? at : null;
  }, { capture: true, passive: true });
  window.addEventListener('mousedown', (e) => {
    taking = true;
    setTimeout(() => (taking = false));
    press = null;
    down = false;
    const at = e.target instanceof Element ? e.target : null;
    if (!at || at.closest(FIELDS)) return;
    const on = at.closest<HTMLElement>(CONTROLS);
    const card = cardOf(at);
    if (!card && !on?.hasAttribute('data-confirms')) return;
    const had = document.activeElement;
    // A finger's comes with its click.
    if (!finger) press = { on, card, had, stays: false, quiet: pointed };
    down = !finger && !on;
    if (on) {
      if (finger) return;
      e.preventDefault();
      if (had?.matches('.ask-panel') && isOn(card, had)) (hush(had), pointed = true);
    } else if (card && !(isOn(card, had) && ringed === had)) {
      const panel = isOn(card, had) ? at.closest('.ask-panel') : null;
      hush(panel);
      pointed = !!panel;
      // Its words can still be selected; what holds them just isn't there for the keyboard at the moment.
      const took: Array<[Element, string]> = [];
      for (let el: Element | null = at; el && el !== panel; el = el.parentElement) {
        const tab = el.getAttribute('tabindex');
        if (tab !== null && cardOf(el)) (took.push([el, tab]), el.removeAttribute('tabindex'));
      }
      setTimeout(() => took.forEach(([el, tab]) => el.setAttribute('tabindex', tab)));
    }
  }, true);
  window.addEventListener('click', (e) => {
    const { on, card, had } = press ?? {};
    if (!press || !on || e.detail === 0 || !(e.target instanceof Element) || e.target.closest(CONTROLS) !== on) return;
    const was = isOn(card ?? null, had ?? null);
    if (on.matches(PICKS) || (was && on.matches(OPENS))) {
      press.stays = true;
      on.focus({ preventScroll: true });
      if (!on.matches(PICKS)) hush(on);
      // A pick may be the answer; what only shows more leaves this as it was.
      pointed = on.matches(PICKS) || press.quiet;
    } else if (card && !on.matches(OPENS) && (was || nowhere(had))) {
      press.stays = pointed = true;
      const panel = on.closest<HTMLElement>('.ask-panel');
      if (!panel) return void (was && (had as HTMLElement).blur());
      panel.focus({ preventScroll: true });
      hush(panel);
    }
  }, true);
  window.addEventListener('keydown', (e) => {
    if (released && released.keyed === undefined) released.keyed = document.activeElement;
    if (!/^(Tab|Arrow)/.test(e.key)) return;
    pointed = false;
    // On a panel they go to a choice, which ends it; on a title they may have nowhere to go.
    if (quietly?.matches('.card-title')) hush(null);
  }, true);
  window.addEventListener('focusin', (e) => !cardOf(e.target as Element) && (pointed = false), true);
  window.addEventListener('focusout', (e) => void (e.target === quietly && hush(null)), true);
  window.addEventListener('mouseup', (e) => {
    down = false;
    const p = press;
    if (!p) return;
    // On Linux the middle button puts what was last selected where the keyboard is: in the words.
    if (e.button === 1) e.preventDefault();
    // At once, for a key right behind it, and after its click, which a label passes on to its box.
    if (!p.on) giveBack(p);
    released = p;
    setTimeout(() => {
      if (released === p) released = null;
      // Not from where a key has taken it since (Tab, on a busy page).
      if (p.keyed === undefined || p.keyed === document.activeElement) giveBack(p);
    });
  }, true);
  window.addEventListener('blur', () => (down = false));
}
