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
$$('[data-say]').forEach((b) => b.addEventListener('click', async (e) => {
  e.preventDefault();
  const answer = b.dataset.say, mine = ++turn;
  let done = false;
  const settle = () => { if (done || mine !== turn) return; done = true; calm(!!answer); if ((root.dataset.said ?? '') !== answer) words(answer); };
  // From a keyboard, or when less motion is wanted, it changes at once.
  if (keyed || !e.detail || still.matches || !document.startViewTransition) return settle();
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

$$('.copy').forEach((b) => b.addEventListener('click', async () => {
  const pre = $(`#${b.dataset.copy}`);
  try { await navigator.clipboard.writeText(pre.textContent); b.textContent = 'Copied'; }
  catch { getSelection().selectAllChildren(pre); b.textContent = 'Selected'; }
  clearTimeout(b.timer);
  b.timer = setTimeout(() => { b.textContent = 'Copy'; }, 2400);
}));
}
