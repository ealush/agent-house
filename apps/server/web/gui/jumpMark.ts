// Lights the message a jump took you to (gui.css .jump-mark): a rail jump lightly, a search
// result or a link to the message deeper. Gone once its beats are done (Reduce Motion holds it still
// that long: the app's 1.05 s and 1.7 s).
const timers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

export function markJump(el: HTMLElement, deep = false) {
  clearTimeout(timers.get(el));
  el.classList.remove('jump-mark', 'deep');
  // Again from its first beat when it's lit already.
  void el.offsetWidth;
  el.classList.add('jump-mark');
  if (deep) el.classList.add('deep');
  timers.set(
    el,
    setTimeout(() => el.classList.remove('jump-mark', 'deep'), deep ? 1700 : 1200),
  );
}
