// The page works without this: answering then uses plain links to #yes, #always and #no, and there is no Copy.
{
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const root = document.documentElement;
root.classList.add('js');

// The opening Inbox. Answering takes the pink out of the page, through the point that was pressed; then the words change.
const still = matchMedia('(prefers-reduced-motion: reduce)');
const calm = (on) => {
  root.toggleAttribute('data-calm', on);
  $('meta[name=theme-color]').content = on ? '#ffffff' : '#d81b60';
};
const words = (answer) => {
  if (answer) root.dataset.said = answer; else delete root.dataset.said;
  const at = $(answer ? '.clear h2' : '#ask-title');
  at.focus({ preventScroll: true });
  at.scrollIntoView({ block: 'nearest' });
};
/** Changes the page under a circle that shrinks to the point, or grows from it. */
let moving;
const wipe = async (on, x, y) => {
  root.classList.add('wipe');
  try {
    moving = document.startViewTransition(() => calm(on));
    await moving.ready;
    const far = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    const full = `circle(${far}px at ${x}px ${y}px)`, none = `circle(0px at ${x}px ${y}px)`;
    root.animate({ clipPath: on ? [full, none] : [none, full] }, {
      duration: 520, easing: 'cubic-bezier(.65, 0, .2, 1)', fill: 'both', pseudoElement: `::view-transition-${on ? 'old' : 'new'}(root)`,
    });
    await moving.finished;
  } finally { root.classList.remove('wipe'); }
};
const fade = (names, from, to, duration) => Promise.all($$(names).filter((e) => e.offsetParent)
  .map((e) => e.animate({ opacity: [from, to] }, { duration, easing: 'ease-out' }).finished));
let turn = 0, keyed = false;
addEventListener('keydown', () => { keyed = true; }, true);
addEventListener('pointerdown', () => { keyed = false; }, true);
/** From a keyboard, or when less motion is wanted, things change at once. */
const atOnce = (e) => keyed || !e.detail || still.matches || !document.startViewTransition;
$$('[data-say]').forEach((b) => b.addEventListener('click', async (e) => {
  e.preventDefault();
  const answer = b.dataset.say, mine = ++turn;
  let done = false;
  const settle = () => { if (done || mine !== turn) return; done = true; calm(!!answer); if ((root.dataset.said ?? '') !== answer) words(answer); };
  if (atOnce(e)) return settle();
  // Whatever becomes of the animation (the window can be resized under it), the answer lands.
  setTimeout(() => { if (!done && mine === turn) { moving?.skipTransition(); settle(); } }, 1500);
  try {
    if (answer) await wipe(true, e.clientX, e.clientY);
    if (done || mine !== turn) return;
    await fade(answer ? '.request' : '.clear, .new, .not', 1, 0, 110);
    if (done || mine !== turn) return;
    words(answer);
    fade(answer ? '.clear, .new, .not' : '.request', 0, 1, 200);
    if (!answer) await wipe(false, e.clientX, e.clientY);
  } catch { /* skipped */ }
  settle();
}));

// A picture opens over the page, growing from where it stands. Without this, it's a link to the picture.
const big = document.createElement('dialog');
big.className = 'big';
big.setAttribute('aria-label', 'Screenshot');
big.innerHTML = '<button type="button">Close</button><div></div>';
document.body.append(big);
const holder = $('div', big);
let opened, large, moves = 0;
/** Closing gives the focus back to the picture's link, and Firefox scrolls to it: the page stays where it was. */
const shut = () => { const top = scrollY; big.close(); scrollTo({ top, behavior: 'instant' }); };
/** Runs `change`, moving the picture from one element to the other, unless it should be at once. */
const morph = async (e, from, to, change) => {
  const mine = ++moves, named = (a, b) => { from.style.viewTransitionName = a; to.style.viewTransitionName = b; };
  if (atOnce(e)) { named('', ''); return change(); }
  named('shot', '');
  try {
    const move = document.startViewTransition(() => { named('', ''); change(); if (mine === moves) named('', 'shot'); });
    move.ready.catch(() => {});
    await move.finished;
  } catch { /* skipped */ }
  if (mine === moves) named('', '');
};
/** As large as the window, but never too small to read, or hardly larger than it was: then it scrolls. Not so large that it blurs. */
const fit = () => {
  if (!big.open) return;
  const ratio = opened.clientWidth / opened.clientHeight, side = innerWidth > 700 ? 48 : 24;
  const inside = Math.min(innerWidth - side, (innerHeight - 92) * ratio);
  const width = Math.min(opened.closest('a').dataset.w * .75, Math.max(inside, ratio > 1.2 ? Math.max(900, Math.min(innerWidth - side, opened.clientWidth * 1.15)) : Math.min(innerWidth - side, 440)));
  large.style.width = `${Math.round(width)}px`;
  big.classList.toggle('fits', width <= inside + 1);
};
$$('.zoom').forEach((a) => a.addEventListener('click', async (e) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  const from = $('img', a), picture = $('picture', a).cloneNode(true), to = $('img', picture);
  const { borderWidth, borderStyle, borderColor, borderRadius } = getComputedStyle(from);
  to.loading = 'eager';
  Object.assign(to.style, { borderWidth, borderStyle, borderColor, borderRadius });
  await morph(e, from, to, () => {
    holder.replaceChildren(picture);
    opened = from; large = to;
    if (!big.open) big.showModal();
    fit();
    big.scrollTo(0, 0);
  });
  // It opens with the file the page already has; the sharper one takes its place.
  $$('source, img', picture).forEach((s) => { s.sizes = to.style.width; });
}));
// Any press closes it, but for one on a picture that scrolls. While it moves, a press lands on the page's root.
addEventListener('click', (e) => {
  if (!big.open || e.defaultPrevented || (e.target === large && !big.classList.contains('fits'))) return;
  morph(e, large, opened, shut);
});
big.addEventListener('cancel', (e) => { e.preventDefault(); shut(); });
addEventListener('resize', fit);

$$('.copy').forEach((b) => b.addEventListener('click', async () => {
  const pre = $(`#${b.dataset.copy}`);
  try { await navigator.clipboard.writeText(pre.textContent); b.textContent = 'Copied'; }
  catch { getSelection().selectAllChildren(pre); b.textContent = 'Selected'; }
  clearTimeout(b.timer);
  b.timer = setTimeout(() => { b.textContent = 'Copy'; }, 2400);
}));
}
