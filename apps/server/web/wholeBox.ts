import { calm, DUR, EASE } from './motion.ts';

/** Clear of what it ends under. */
const GAP = 8;

/** The line `el`'s caret is on, in sight. Its place is measured in a copy that ends there. */
export function caretInSight(el: HTMLTextAreaElement) {
  const copy = el.cloneNode() as HTMLTextAreaElement;
  copy.value = el.value.slice(0, el.selectionEnd);
  copy.removeAttribute('id');
  copy.inert = true;
  copy.style.cssText = `position: absolute; visibility: hidden; width: ${el.clientWidth}px; height: 0 !important; min-height: 0`;
  el.after(copy);
  const end = copy.scrollHeight;
  copy.remove();
  if (end > el.scrollTop + el.clientHeight) el.scrollTop = end - el.clientHeight;
}

/**
 * The message box over the whole conversation, from the session's header to where its bottom line is, which stays put.
 * The page under it keeps the room it had: the box grows out of its own margin, so nothing in the conversation moves,
 * and it's all where it was once the box is small again. Returns what undoes it.
 */
export function fill(form: HTMLElement): () => void {
  const main = form.closest<HTMLElement>('.session-main') ?? document.body;
  const rest = form.offsetHeight;
  const own = parseFloat(getComputedStyle(form).marginTop) || 0;
  form.toggleAttribute('data-whole', true);
  let tall = rest;
  const fit = () => {
    // A phone's header lies over the conversation; beside a list it ends where the conversation begins.
    const head = parseFloat(getComputedStyle(form).getPropertyValue('--mobile-header-height')) || 0;
    const top = main.getBoundingClientRect().top + (form.classList.contains('mobile') ? head : 0) + GAP;
    tall = Math.max(rest, Math.floor(form.getBoundingClientRect().bottom - top));
    form.style.height = `${tall}px`;
    // What a list of names takes of it (styles.css, [data-naming]).
    form.style.setProperty('--named', `${Math.min(264, Math.max(140, Math.round(tall * 0.4)))}px`);
    form.style.marginTop = `${own - (tall - rest)}px`;
  };
  const rise = (from: number, to: number) => !calm() && form.animate([from, to].map((y) => ({ clipPath: `inset(${y}px -48px -48px round 24px)` })), { duration: DUR.move, easing: EASE });
  fit();
  rise(tall - rest, 0);
  const watch = new ResizeObserver(fit);
  watch.observe(main);
  window.visualViewport?.addEventListener('resize', fit);
  return () => {
    watch.disconnect();
    window.visualViewport?.removeEventListener('resize', fit);
    form.toggleAttribute('data-whole', false);
    form.style.height = form.style.marginTop = '';
  };
}
