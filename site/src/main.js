// The page works without this: it adds the hero's try-it card, the clips, the tabs and the Copy buttons.
{
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const still = matchMedia('(prefers-reduced-motion: reduce)');

// Answer an agent: its window goes from pink to lit, and the next one asks.
const card = $('#ask-card');
const room = (id) => $(`[data-room="${id}"]`);
const asks = [
  { room: 'claude', who: 'Rotate API keys', agent: 'Claude Code', what: 'Wants to run a command', cmd: '$ ./keys/rotate.sh', acts: ['Yes', 'No'] },
  { room: 'openai', who: 'Audit log', agent: 'Codex', what: 'Where should sign-in sessions be stored?', acts: ['Postgres', 'Redis'] },
  { room: 'gemini', who: 'Deploy to staging?', agent: 'Gemini', what: 'All 212 tests passed. Going ahead starts the deploy.', acts: ['Go ahead', 'Stop here'] },
];
const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
let at = 0;
const show = (focus) => {
  const a = asks[at];
  $$('.rooms .needs').forEach((r) => { r.className = 'on'; });
  // Nobody waiting: every light comes on.
  $$('[data-room]').forEach((r) => { if (r.dataset.was === undefined) r.dataset.was = r.className; if (!a) r.className = 'on'; else if (at === 0) r.className = r.dataset.was; });
  const parts = [];
  if (a) {
    room(a.room).className = 'needs';
    const who = make('p', 'who');
    who.append($('.logo', room(a.room)).cloneNode(true), make('b', '', a.who), make('span', '', a.agent));
    parts.push(who, make('p', 'what', a.what));
    if (a.cmd) { const c = make('p', 'cmd'); c.append(make('code', '', a.cmd)); parts.push(c); }
    const acts = make('p', 'acts');
    a.acts.forEach((t, i) => { const b = make('button', i ? '' : 'yes', t); b.type = 'button'; acts.append(b); });
    parts.push(acts);
  } else {
    parts.push(make('p', 'who quiet', 'Everyone is back at work'), make('p', 'what', 'That’s the idea. You answer, they carry on.'));
    const acts = make('p', 'acts'), again = make('button', '', 'Start again');
    again.type = 'button'; acts.append(again); parts.push(acts);
  }
  $('#ask-count').textContent = a ? 'Needs you' : 'Nobody needs you';
  $('#ask-n').textContent = a ? `${at + 1} of ${asks.length}` : '';
  $('#ask').classList.toggle('done', !a);
  card.replaceChildren(...parts);
  if (focus) $('button', card).focus({ preventScroll: true });
};
card.addEventListener('click', (e) => {
  if (!e.target.closest('button')) return;
  at = (at + 1) % (asks.length + 1);
  show(true);
});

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
