// The page works without this: it adds the clips, the tabs and the Copy buttons.
{
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const still = matchMedia('(prefers-reduced-motion: reduce)');

// Clips: play while on screen, unless the visitor asked for less motion or paused it.
const narrow = matchMedia('(max-width: 700px)');
const start = (btn) => {
  const src = (narrow.matches && btn.dataset.small) || btn.dataset.clip;
  let v = $('video', btn.parentElement);
  if (v && v.getAttribute('src') !== src) { v.classList.remove('ready'); v.src = src; v.addEventListener('playing', () => { v.classList.add('ready'); }, { once: true }); }
  if (!v) {
    v = document.createElement('video');
    Object.assign(v, { muted: true, loop: true, playsInline: true, src });
    v.setAttribute('aria-hidden', 'true');
    v.addEventListener('playing', () => { v.classList.add('ready'); }, { once: true });
    btn.before(v);
  }
  v.play().then(() => { btn.classList.add('on'); btn.setAttribute('aria-label', 'Pause the clip'); }, () => {});
};
const stop = (btn) => { $('video', btn.parentElement)?.pause(); btn.classList.remove('on'); btn.setAttribute('aria-label', 'Play the clip'); };
const seen = new IntersectionObserver((list) => list.forEach(({ target, isIntersecting }) => {
  if (!isIntersecting) stop(target);
  else if (!still.matches && !target.dataset.paused) start(target);
}), { threshold: 0.6 });
$$('.play').forEach((b) => {
  seen.observe(b);
  b.addEventListener('click', () => { if (b.classList.contains('on')) { b.dataset.paused = '1'; stop(b); } else { delete b.dataset.paused; start(b); } });
});
// The window crossed to the other layout, or the visitor now wants less motion.
narrow.addEventListener('change', () => $$('.play').forEach((b) => { if (b.classList.contains('on')) start(b); else $('video', b.parentElement)?.classList.remove('ready'); }));
still.addEventListener('change', () => { if (still.matches) $$('.play.on').forEach(stop); });

// Tabs: click, or arrow keys, Home and End.
const tabs = $$('[role=tab]');
const pick = (t, focus) => {
  tabs.forEach((x) => { const on = x === t; x.setAttribute('aria-selected', on); x.tabIndex = on ? 0 : -1; $(`#${x.getAttribute('aria-controls')}`).toggleAttribute('data-off', !on); });
  if (focus) t.focus();
};
document.documentElement.classList.add('js');
tabs.forEach((t, i) => {
  t.addEventListener('click', () => pick(t));
  t.addEventListener('keydown', (e) => {
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (to !== undefined) { e.preventDefault(); pick(tabs[(to + tabs.length) % tabs.length], true); }
  });
});

$$('.copy').forEach((b) => b.addEventListener('click', async () => {
  const pre = $(`#${b.dataset.copy}`);
  try { await navigator.clipboard.writeText(pre.textContent); b.textContent = 'Copied'; }
  catch { getSelection().selectAllChildren(pre); b.textContent = 'Press Ctrl+C'; }
  setTimeout(() => { b.textContent = 'Copy'; }, 2000);
}));
}
