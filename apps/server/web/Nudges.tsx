import { memo, useEffect, useRef, useSyncExternalStore } from 'react';
import { kit, nudges, type Nudge } from './attention.ts';
import { Icon } from './icons.tsx';

// Nudges, as the app's (Overlays.swift NudgeStack): a card at the top for a session you aren't
// looking at that just started needing you or finished, with Open and ×. Up to three, newest
// last; a finished one goes by itself after a while; a swipe up or sideways (or ×) puts one away,
// with Undo. Said aloud already (attention.ts), so the cards themselves stay quiet. The page's
// own parts come in attention.ts's `kit`, for the reason given there.

/** A finished nudge stays this long (the app's six seconds). */
const FINISHED_MS = 6000;

export const Nudges = memo(function Nudges() {
  const all = useSyncExternalStore(nudges.subscribe, nudges.get);
  const stack = useRef<HTMLElement | null>(null);
  // In the top layer, so a card shows over an open sheet as the app's overlay window does; below
  // a session's header, never over its buttons (as toasts sit, toast.tsx).
  useEffect(() => {
    const el = stack.current;
    if (!el || !all.length) return;
    const bars = [...document.querySelectorAll<HTMLElement>('.mobile-session-chrome, .session-head')]
      .filter((h) => h.checkVisibility?.() !== false)
      .map((h) => h.getBoundingClientRect())
      // At the top of the page: below a phone's status bar (a notch's is ~60 px) counts.
      .filter((r) => r.height > 0 && r.top < 120);
    el.style.top = bars.length ? `${Math.round(Math.max(...bars.map((r) => r.bottom)) + 8)}px` : '';
    try {
      el.hidePopover?.();
      el.showPopover?.();
    } catch {}
  }, [all]);
  const newest = all.at(-1);
  const felt = useRef(0);
  useEffect(() => {
    if (!newest || newest.id <= felt.current) return;
    felt.current = newest.id;
    kit.haptic(newest.kind === 'needs' ? 'warning' : 'success');
  }, [newest]);
  if (!all.length) return null;
  return (
    <section ref={stack} popover="manual" className="nudge-stack" aria-label="Sessions that need you">
      {all.map((n) => (
        <NudgeCard key={n.id} n={n} />
      ))}
    </section>
  );
});

function put(n: Nudge) {
  nudges.dismiss(n.id);
  kit.toast({ text: `Dismissed ${n.title}`, undo: () => nudges.restore(n) });
}

function NudgeCard({ n }: { n: Nudge }) {
  const { AgentLogo, Pressable, gesture } = kit;
  const { Drag, project, settle } = gesture;
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (n.kind !== 'finished') return;
    const t = window.setTimeout(() => nudges.dismiss(n.id), FINISHED_MS);
    return () => window.clearTimeout(t);
  }, [n]);

  // Swiped away: up or sideways, from anywhere on it but its buttons (toast.tsx's physics).
  const drag = useRef<InstanceType<typeof Drag> | null>(null);
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest('button')) return;
    drag.current = new Drag(e.clientX, e.clientY, e.timeStamp);
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || !el.current) return;
    d.move(e.clientX, e.clientY, e.timeStamp);
    const up = Math.min(0, d.dy);
    el.current.style.transform = `translate3d(${d.dx}px, ${up}px, 0)`;
    el.current.style.opacity = String(1 - Math.min(0.8, Math.max(Math.abs(d.dx) / 240, -up / 80)));
  };
  const onUp = (e?: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    const node = el.current;
    if (!d || !node) return;
    const v = d.velocity(e?.timeStamp);
    const sideways = Math.abs(project(d.dx, v.x)) > node.offsetWidth * 0.4;
    const upward = project(Math.min(0, d.dy), Math.min(0, v.y)) < -40;
    if (sideways || upward) {
      const to = sideways ? `translate3d(${Math.sign(project(d.dx, v.x)) * node.offsetWidth * 1.2}px, 0, 0)` : 'translate3d(0, -120%, 0)';
      settle(node, { transform: to, opacity: '0' }, { speed: Math.abs(sideways ? v.x : v.y), distance: node.offsetWidth }).finished.then(
        () => put(n),
        () => put(n),
      );
      return;
    }
    settle(node, { transform: 'translate3d(0, 0, 0)', opacity: '1' }, { commit: false }).finished.then(
      () => {
        node.style.transform = '';
        node.style.opacity = '';
      },
      () => {},
    );
  };

  const needs = n.kind === 'needs';
  return (
    <div ref={el} className={`nudge ${needs ? 'needs' : 'finished'}`} role="group" aria-label={`${n.title}, ${needs ? 'needs you' : 'finished'}`} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
      <AgentLogo id={n.agent} size={24} />
      <span className="nudge-text">
        <span className="nudge-title">{n.title}</span>
        <span className="nudge-kind">
          <Icon name={needs ? 'bell' : 'check'} size={12} />
          {needs ? 'Needs you' : 'Finished'}
        </span>
      </span>
      <Pressable className="nudge-open" haptic="tap" onClick={() => nudges.open(n)}>
        Open
      </Pressable>
      <Pressable className="icon-btn small nudge-x" aria-label="Dismiss" onClick={() => put(n)}>
        <Icon name="close" size={14} />
      </Pressable>
    </div>
  );
}
