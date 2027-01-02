// What stands where something is loading, and where there is nothing yet: loaded with the pages that show them. A session's own state is states.tsx.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from './icons.tsx';

/**
 * Its children only once a beat has passed: a wait shorter than that shows nothing at all,
 * instead of a "Loading…" that flashes and goes (the app waits a beat too).
 */
export function AfterABeat({ ms = 400, children }: { ms?: number; children: ReactNode }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShown(true), ms);
    return () => clearTimeout(t);
  }, [ms]);
  return shown ? <>{children}</> : null;
}

/** Grey bars where text is coming: the shape of what's loading, not a word about it. */
export function Skeleton({ lines = 3, className = '' }: { lines?: number; className?: string }) {
  return (
    <div className={`skeleton ${className}`} aria-hidden>
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} className="skeleton-line" />
      ))}
    </div>
  );
}

const ROOM = 'ah.room.v1';

/** The heights kept, for the width they were measured at: another width wraps otherwise. */
function rooms(): Record<string, number> {
  try {
    const kept = JSON.parse(localStorage.getItem(ROOM) ?? '{}') as { width?: number; at?: Record<string, number> };
    return (kept.width === innerWidth && kept.at) || {};
  } catch {
    return {};
  }
}

/**
 * Room for a part still being read, so what stands under it is in its place from the start: the
 * height it had last on this device (a number, nothing of what it says), or `usual` the first time
 * ([on a phone, elsewhere]). `data` is what was read: null while waiting, 'none' when this host has
 * no such part, false when it couldn't be read. Put `ref` on the part, and `height` on what stands
 * there while `waiting`.
 */
export function useRoom<T extends HTMLElement = HTMLDivElement>(id: string, data: unknown, usual: [phone: number, wide: number]) {
  const ref = useRef<T>(null);
  const waiting = data === null;
  const height = waiting ? (rooms()[id] ?? usual[matchMedia('(max-width: 760px)').matches ? 0 : 1]) : 0;
  useEffect(() => {
    if (data === null || data === false) return;
    let live = true;
    const keep = () => {
      const now = data === 'none' ? 0 : ref.current && ref.current.getBoundingClientRect().height;
      const at = rooms();
      if (!live || now === null || at[id] === now) return;
      try {
        localStorage.setItem(ROOM, JSON.stringify({ width: innerWidth, at: { ...at, [id]: now } }));
      } catch {
        /* Private mode: the usual height each time. */
      }
    };
    // As it's shown: a part that fits itself to its width (Usage's chart) has done so by the next frame.
    const frame = requestAnimationFrame(() => {
      keep();
      // Measured before its own fonts were here: its words stand otherwise in them. Asked only now, since laying them out is what sends for a font they're the first to need.
      if (document.fonts.status !== 'loaded') void document.fonts.ready.then(keep);
    });
    return () => {
      live = false;
      cancelAnimationFrame(frame);
    };
  }, [id, data]);
  return { ref, waiting, height, style: waiting ? { minHeight: height } : undefined };
}

/** In a card that has its room (useRoom): the part still being read, as high as what's left. `quiet`: it isn't on its way any more, or some of it is here. */
export function RoomWait({ quiet = false }: { quiet?: boolean }) {
  return <div className="room-wait">{!quiet && <Loading />}</div>;
}

/** Something loading: after a beat, its placeholder, and "Loading" for a screen reader. */
export function Loading({ lines = 3, label = 'Loading', className = '' }: { lines?: number; label?: string; className?: string }) {
  return (
    <AfterABeat>
      <div className={`loading ${className}`} role="status">
        <span className="sr-only">{label}…</span>
        <Skeleton lines={lines} />
      </div>
    </AfterABeat>
  );
}

/** Nothing here yet: what would be, and how to get some (ContentUnavailableView). */
export function EmptyState({ icon, title, detail, action }: { icon?: IconName; title: string; detail?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-state">
      {icon && (
        <span className="empty-state-icon" aria-hidden>
          <Icon name={icon} size={28} />
        </span>
      )}
      <p className="empty-state-title">{title}</p>
      {detail && <p className="empty-state-detail">{detail}</p>}
      {action}
    </div>
  );
}
