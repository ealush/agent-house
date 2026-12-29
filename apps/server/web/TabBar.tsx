import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { Glide } from './Glide.tsx';
import { Icon } from './icons.tsx';
import { AhMenu, type MenuEntry } from './AhMenu.tsx';

// The app's tabs (apps/ios SceneRootController): every session is in the Inbox, Review is the
// phone's way to its stacks, and More holds what has no tab (Notes, Jobs, Usage, Worktrees, the
// commands). Search sits apart at the bar's end, as iOS 26's search tab does.
const TABS = ['inbox', 'briefing', 'review', 'more'] as const;
export type Tab = (typeof TABS)[number];
const ICON = { briefing: 'history', inbox: 'inbox', review: 'stack', more: 'more' } as const;

// How far above or below the bar a sliding finger can stray and still pick a tab.
const SLOP = 48;

/** The click that follows a press already handled on its lift, if one comes soon: nobody else's. */
function swallowClick() {
  const eat = (e: Event) => {
    e.stopPropagation();
    e.preventDefault();
  };
  addEventListener('click', eat, { capture: true, once: true });
  setTimeout(() => removeEventListener('click', eat, { capture: true }), 500);
}

/** The tab a finger at (x, y) is over: the nearest one along the bar, or none once it leaves the bar. */
function tabAt(bar: DOMRect, tabs: { left: number; right: number }[], x: number, y: number): number | null {
  if (y < bar.top - SLOP || y > bar.bottom + SLOP) return null;
  let best = 0;
  let gap = Infinity;
  tabs.forEach((r, i) => {
    const d = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
    if (d < gap) [best, gap] = [i, d];
  });
  return best;
}

/**
 * The phone's tab bar. Tap a tab, or press anywhere on the bar and slide: the thumb
 * follows the finger from tab to tab, and lifting it picks the tab under it, as on
 * iOS. Sliding well off the bar puts the thumb back and picks nothing.
 *
 * Beside it, apart, Search: its tap puts the keyboard up inside the tap itself (`onSearch`
 * focuses a field there: iOS Safari raises the keyboard for no other focus). More opens its
 * menu (`more`) as a sheet over the bar.
 */
/** `shown`: the tab you're on ('search' for Search). `badges`: a count on a tab's icon (what needs you, on the Inbox's); none at 0. */
export function TabBar({ shown, badges, onPick, onSearch, more, briefing }: { briefing: boolean; shown: Tab | 'search'; badges: Partial<Record<Tab, number>>; onPick: (tab: Tab) => void; onSearch: () => void; more: MenuEntry[] }) {
  const tabs = TABS.filter((p) => p !== 'briefing' || briefing);
  const moreButton = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const pick = (tab: Tab) => (tab === 'more' ? setMoreOpen(true) : onPick(tab));
  const nav = useRef<HTMLElement>(null);
  // The tab under the finger while it is down; the thumb shows it until the finger lifts.
  const [held, setHeld] = useState<Tab | null>(null);
  // A press already picked on lift: the click that follows it is the same press.
  const picked = useRef(false);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const under = (x: number, y: number): Tab | null => {
    const el = nav.current;
    if (!el) return null;
    const bounds = [...el.querySelectorAll<HTMLElement>(':scope > button')].map((b) => b.getBoundingClientRect());
    const i = tabAt(el.getBoundingClientRect(), bounds, x, y);
    return i === null ? null : tabs[i];
  };

  const press = (e: PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary) return;
    picked.current = false;
    stop.current?.();
    const id = e.pointerId;
    setHeld(under(e.clientX, e.clientY));
    // On the window, so a mouse that leaves the bar is still followed (a finger always is).
    const move = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId === id) setHeld(under(ev.clientX, ev.clientY));
    };
    const lift = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== id) return;
      end();
      setHeld(null);
      if (ev.type === 'pointercancel') return;
      picked.current = true;
      const tab = under(ev.clientX, ev.clientY);
      // More's sheet is up before this tap's click arrives: that click isn't a tap on its scrim.
      if (tab === 'more') swallowClick();
      if (tab) pick(tab);
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', lift);
      window.removeEventListener('pointercancel', lift);
      stop.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', lift);
    window.addEventListener('pointercancel', lift);
    stop.current = end;
  };

  // A keyboard (or assistive) click has no press before it: it picks here.
  const click = (e: MouseEvent, tab: Tab) => {
    if (picked.current && e.detail > 0) return;
    pick(tab);
  };

  const on = held ?? shown;
  return (
    <div className="tabdock">
      <nav ref={nav} className={`tabbar ${held ? 'held' : ''}`} data-rove onPointerDown={press}>
        <Glide match=".on" className="thumb" />
        {tabs.map((p) => (
          <button key={p} ref={p === 'more' ? moreButton : undefined} className={on === p ? 'on' : ''} aria-current={shown === p ? 'page' : undefined} aria-haspopup={p === 'more' ? 'menu' : undefined} aria-expanded={p === 'more' ? moreOpen : undefined} onClick={(e) => click(e, p)}>
            <span className="tab-icon">
              <Icon name={ICON[p]} size={24} />
              {(badges[p] ?? 0) > 0 && <span className="badge" data-rolls="">{badges[p]}</span>}
            </span>
            <span className="tab-label">{p[0].toUpperCase() + p.slice(1)}</span>
          </button>
        ))}
      </nav>
      <button type="button" className={`tabdock-round ${shown === 'search' ? 'on' : ''}`} onClick={onSearch} aria-label="Search" aria-current={shown === 'search' ? 'page' : undefined}>
        <Icon name="search" size={24} />
      </button>
      <AhMenu label="More" trigger={moreButton} open={moreOpen} onOpenChange={setMoreOpen} sheet items={more} />
    </div>
  );
}
