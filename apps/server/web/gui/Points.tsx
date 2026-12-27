import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { onPressOutside } from '../closingPress.ts';
import { Icon, type IconName } from '../icons.tsx';
import { pullLabel, reviewable, type PullRef } from '../pullLinks.ts';
import { lookAt, pullKey, standing, usePullStand, type PullMark, type PullWord } from '../pullStands.ts';
import { useGui } from './context.ts';
import { room } from './room.ts';

// Points (points.ts): each item of such a list has a mark where its bullet was, a dot or how the pull
// request it's about stands now. And a pull request's name: a chip that shows the same, and opens a
// small card with its title and its review. The mark is a picture with a label, never text: an item's
// words are what a quote takes and is found by.

// Told apart by their shape alone, with no color to go by.
const GLYPH: Partial<Record<PullMark, IconName>> = { pass: 'check', fail: 'close', merged: 'merge', closed: 'ban', draft: 'edit', open: 'pull', old: 'history' };
const CLOCK = 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5V12l3 2';
const ASK = 'M8.5 8.5a3.5 3.5 0 1 1 5.3 3c-1.2.7-1.8 1.4-1.8 2.8M12 18.4v.1';

function Glyph({ mark, size }: { mark: PullMark; size: number }) {
  const icon = GLYPH[mark];
  if (icon) return <Icon name={icon} size={size} />;
  // Only here, so not among the page's icons.
  return (
    <svg className="icon" viewBox="0 0 24 24" style={{ '--icon': `${size / 14}rem` } as CSSProperties} fill="none" stroke="currentColor" strokeWidth={mark === 'none' ? 2.2 : 1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={mark === 'none' ? ASK : CLOCK} />
    </svg>
  );
}

/** The pull request a point is about: in its words the name needs no mark of its own. */
const PointPull = createContext<string | null>(null);

/** An item of a list of points. */
export function Point({ children, ...item }: ComponentProps<'li'> & { 'data-pull'?: string }) {
  const { pulls } = useGui();
  const named = item['data-pull'];
  const cut = named?.lastIndexOf('#') ?? -1;
  const pull = named ? { repo: named.slice(0, cut), number: Number(named.slice(cut + 1)) } : null;
  const live = !!pulls?.stands && reviewable(pulls.repos, pull);
  // `data-live`: a mark can come, so there's room for it.
  return (
    <li {...item} data-live={live || undefined}>
      <PointMark pull={live ? pull : null} />
      <PointPull value={live && pull ? pullKey(pull) : null}>{children}</PointPull>
    </li>
  );
}

function PointMark({ pull }: { pull: PullRef | null }) {
  const [seen, word] = usePullStand(pull);
  const now = word && standing(word);
  // It turned while you were looking (its checks came through): that shows. Not when it's first known.
  const was = useRef<PullMark | null>(null);
  const turned = !!now && !!was.current && was.current !== now.mark;
  useEffect(() => {
    was.current = now?.mark ?? null;
  });
  if (!now) return <span ref={seen} className="point-mark" aria-hidden />;
  return (
    <span ref={seen} className={`point-mark is-${now.mark}`} role="img" aria-label={now.words} title={now.words}>
      <span key={now.mark} className={turned ? 'turned' : undefined}>
        <Glyph mark={now.mark} size={13} />
      </span>
    </span>
  );
}

/** A pull request's name, in a repository this host reviews. The link is GitHub's, for a new tab with a modifier. */
export function PullChip({ pull, href, children }: { pull: PullRef; href: string; children: ReactNode }) {
  const pulls = useGui().pulls!;
  const own = useContext(PointPull) === pullKey(pull);
  const [seen, word] = usePullStand(pulls.stands ? pull : null);
  const [card, setCard] = useState<{ anchor: HTMLElement; keys: boolean } | null>(null);
  const label = pullLabel(pull);
  const now = word && standing(word);
  const bare = [children].flat().join('') === href;
  return (
    <>
      <a
        ref={seen}
        dir="auto"
        className={`mention-chip pull-chip ${own ? 'pull-name' : now ? `is-${now.mark}` : ''}`}
        href={href}
        title={now ? `${label}: ${now.words}` : `Open ${label} in Review`}
        aria-haspopup={pulls.stands ? 'dialog' : undefined}
        aria-expanded={pulls.stands ? !!card : undefined}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          // An older host can't say how it stands: its review, at once.
          if (!pulls.stands) return pulls.open(pull);
          if (!card) lookAt(pull);
          // Firefox gives Enter on a link a `detail` of 1, as the mouse's; what it hasn't is a pointer.
          setCard(card ? null : { anchor: e.currentTarget, keys: e.detail === 0 || (e.nativeEvent as PointerEvent).pointerType === '' });
        }}
      >
        {!own && (now ? <span className="pull-mark" role="img" aria-label={now.words}><Glyph mark={now.mark} size={13} /></span> : <Icon name="pull" size={13} />)}
        <span>{bare ? label : children}</span>
      </a>
      {card && createPortal(<PullCard {...card} pull={pull} href={href} word={word} onClose={() => setCard(null)} />, card.anchor.closest('.gui') ?? document.body)}
    </>
  );
}

/** Under the name that opened it (over it when there's no room): what it's called, how it stands, and its review. */
function PullCard({ anchor, keys, pull, href, word, onClose }: { anchor: HTMLElement; keys: boolean; pull: PullRef; href: string; word: PullWord | null; onClose: () => void }) {
  const pulls = useGui().pulls;
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<CSSProperties>({ opacity: 0 }); // not hidden: it takes the focus before it's placed
  const label = pullLabel(pull);
  // The page back after a while: how it stands is asked anew, and the card keeps its title and its size meanwhile.
  const last = useRef(word);
  if (word) last.current = word;
  const known = last.current;
  const title = typeof known === 'object' ? known?.title : undefined;
  const words = word ? standing(word).words : 'Asking GitHub how it stands';
  // Where the name is, as the chat moves under the card (its agent goes on writing); out of sight, it closes.
  const place = () => {
    const card = box.current!;
    const name = anchor.getClientRects()[0] ?? anchor.getBoundingClientRect();
    const scroller = anchor.closest<HTMLElement>('.gui-scroll');
    const view = (scroller ?? document.documentElement).getBoundingClientRect();
    const seen = scroller ? room(scroller) : { top: 0, bottom: innerHeight };
    if (name.bottom < seen.top || name.top > seen.bottom) return onClose();
    const left = Math.max(view.left + 12, Math.min(name.left - 14, view.right - card.offsetWidth - 12));
    const under = name.bottom + 8;
    const fits = under + card.offsetHeight <= seen.bottom;
    setAt({ left, top: fits ? under : Math.max(seen.top, name.top - 8 - card.offsetHeight), transformOrigin: `${name.left + name.width / 2 - left}px ${fits ? '0%' : '100%'}` });
  };
  const latest = useRef({ onClose, place });
  latest.current = { onClose, place };
  useLayoutEffect(place, [anchor, title, words]);

  useEffect(() => {
    const close = () => latest.current.onClose();
    const moved = () => latest.current.place();
    const enter = () => box.current?.querySelector<HTMLElement>('.btn')?.focus({ preventScroll: true });
    if (keys) enter();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey) return tab(e);
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (box.current?.contains(document.activeElement)) anchor.focus({ preventScroll: true });
      close();
    };
    // Tab goes through it from its name, though it's at the page's end: in, and then on to what follows the name.
    const tab = (e: KeyboardEvent) => {
      const at = document.activeElement;
      const inside = !!box.current?.contains(at);
      if (e.shiftKey ? inside : at === anchor || at === document.body) {
        e.preventDefault();
        if (inside) anchor.focus({ preventScroll: true });
        else enter();
      } else if (inside || at === anchor) {
        if (inside) anchor.focus({ preventScroll: true });
        close();
      }
    };
    const scroller = anchor.closest('.gui-scroll');
    // What's written over the name moves it without a scroll.
    const grown = new ResizeObserver(moved);
    const feed = anchor.closest('.gui-feed');
    if (feed) grown.observe(feed);
    scroller?.addEventListener('scroll', moved, { passive: true });
    addEventListener('keydown', key, true);
    addEventListener('resize', moved);
    const unpress = onPressOutside((t) => !!box.current?.contains(t) || anchor.contains(t), close);
    return () => {
      grown.disconnect();
      scroller?.removeEventListener('scroll', moved);
      removeEventListener('keydown', key, true);
      removeEventListener('resize', moved);
      unpress();
    };
  }, [anchor, keys]);

  return (
    <div
      ref={box}
      className="pull-card"
      role="dialog"
      aria-label={label}
      style={at}
      onBlur={(e) => {
        // The keyboard went on past it.
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && e.relatedTarget !== anchor) onClose();
      }}
    >
      <b dir="auto">{title || label}</b>
      <span className="pull-card-says">{title ? `${label} · ${words}` : words}</span>
      {known === 'none' ? (
        // Nothing to review; what the link is to (an issue, say) is GitHub's to show.
        <a className="btn small" href={href} target="_blank" rel="noreferrer noopener" onClick={onClose}>
          Open on GitHub
        </a>
      ) : (
        <button
          type="button"
          className="btn small"
          onClick={() => {
            onClose();
            pulls?.open(pull);
          }}
        >
          Review
        </button>
      )}
    </div>
  );
}
