import type { refreshers as Refreshers } from './pull.ts';
import type { haptic as Haptic } from './haptic.ts';

// Pull to refresh (NAV-12), as an iPhone's lists: from the top of a list (pull.ts), a finger
// pulled down brings a spinner down with it, turning as it comes; past its point (a tick says
// so) and let go, the list asks the host again and the spinner turns until it has; short of the
// point it goes back. Only watched, never held: a scroll never waits on it. Loaded after the
// page, on a touch screen, handed what it needs (a lazy part importing the page's own modules
// splits them into more files on its critical path).

/** `leave`: how long the spinner takes to go (motion.ts DUR.move). */
export type Deps = { refreshers: typeof Refreshers; haptic: typeof Haptic; leave: number };

/** How far the spinner comes down (px) before letting go refreshes. */
const POINT = 64;
/** The spinner follows at half the finger's pace, as a rubber band gives. */
const GIVE = 0.5;
const MAX = 110;

let installed = false;

export function installPullRefresh({ refreshers, haptic, leave: leaveMs }: Deps) {
  if (installed) return;
  installed = true;
  type Pull = { list: HTMLElement; refresh: () => Promise<unknown>; x: number; y: number; on: boolean; past: boolean; spinner: HTMLElement | null };
  let pull: Pull | null = null;
  const busy = new WeakSet<Element>();

  const listAt = (target: Element | null): HTMLElement | null => {
    for (let el = target; el; el = el.parentElement) if (refreshers.has(el)) return el as HTMLElement;
    return null;
  };

  const spinnerFor = (list: HTMLElement) => {
    const r = list.getBoundingClientRect();
    const s = document.createElement('div');
    s.className = 'pull-refresh';
    s.setAttribute('role', 'status');
    s.style.left = `${r.left + r.width / 2}px`;
    s.style.top = `${r.top}px`;
    s.innerHTML = '<span class="spinner" aria-hidden="true"></span><span class="sr-only"></span>';
    document.body.append(s);
    return s;
  };

  const place = (p: Pull, by: number) => {
    const d = Math.min(MAX, by * GIVE);
    const s = p.spinner!;
    s.style.transform = `translate3d(-50%, ${d}px, 0)`;
    s.style.opacity = String(Math.min(1, d / POINT));
    // Turns as it comes, a full turn by its point.
    (s.firstElementChild as HTMLElement).style.rotate = `${(d / POINT) * 360}deg`;
    const past = d >= POINT;
    if (past !== p.past) {
      p.past = past;
      if (past) haptic('threshold');
    }
  };

  const leave = (s: HTMLElement) => {
    s.classList.add('leaving');
    setTimeout(() => s.remove(), leaveMs);
  };

  addEventListener(
    'touchstart',
    (e) => {
      pull = null;
      if (e.touches.length !== 1) return;
      const target = e.target as Element | null;
      const list = listAt(target);
      // A field being typed in keeps its drag (one that isn't is part of the list).
      if (!list || busy.has(list) || list.scrollTop > 0 || target?.closest('input, textarea, select, [contenteditable]')?.contains(document.activeElement)) return;
      const t = e.touches[0];
      pull = { list, refresh: refreshers.get(list)!, x: t.clientX, y: t.clientY, on: false, past: false, spinner: null };
    },
    { capture: true, passive: true },
  );

  addEventListener(
    'touchmove',
    (e) => {
      const p = pull;
      if (!p) return;
      const t = e.touches[0];
      const dx = t.clientX - p.x;
      const dy = t.clientY - p.y;
      if (!p.on) {
        // Sideways, upward, or the list has moved off its top: not a pull.
        if (Math.abs(dx) > 10 && Math.abs(dx) > dy) return void (pull = null);
        if (dy < -4 || p.list.scrollTop > 0) return void (pull = null);
        if (dy < 10) return;
        p.on = true;
        p.y = t.clientY - 10;
        p.spinner = spinnerFor(p.list);
        // The row under the finger isn't being pressed any more (styles.css).
        p.list.dataset.pulling = '';
      }
      if (p.list.scrollTop > 0) {
        delete p.list.dataset.pulling;
        p.spinner?.remove();
        return void (pull = null);
      }
      place(p, t.clientY - p.y);
    },
    { capture: true, passive: true },
  );

  const end = () => {
    const p = pull;
    pull = null;
    if (p) delete p.list.dataset.pulling;
    if (!p?.on || !p.spinner) return;
    const s = p.spinner;
    if (!p.past) return leave(s);
    busy.add(p.list);
    s.classList.add('turning');
    s.style.transform = `translate3d(-50%, ${POINT}px, 0)`;
    s.style.opacity = '1';
    (s.lastElementChild as HTMLElement).textContent = 'Refreshing';
    void Promise.resolve()
      .then(() => p.refresh())
      .catch(() => {})
      .finally(() => {
        busy.delete(p.list);
        leave(s);
      });
  };
  addEventListener('touchend', end, true);
  addEventListener('touchcancel', end, true);
}
