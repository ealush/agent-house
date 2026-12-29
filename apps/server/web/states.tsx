import type { Win } from './api.ts';
import { Icon } from './icons.tsx';
import { statusTones, type StatusLabel } from './statusColors.ts';
import { lasted, workingSince } from './activity.ts';
import { useNow } from './clock.ts';
import { statusClass, statusWord } from './status.ts';

// The states every screen has, drawn one way (DS-04, DS-05, A11Y-05), as the app's
// StatusDot, StatusPill, placeholders and empty views are.

/**
 * What a session is doing as a dot, and in words for a screen reader (a dot's colour says
 * nothing to one): working is a ring that pulses, needs you a filled pink dot with a halo,
 * done green, limited amber, idle nothing at all (Style.swift's StatusDot). `pop`: it just
 * changed, so it pops in where the eye can catch it.
 */
export function StatusDot({ w, pop = false }: { w: Pick<Win, 'status' | 'agent' | 'limit' | 'runsOn'>; pop?: boolean }) {
  return (
    <span className={`dot ${statusClass(w)} ${pop ? 'pop' : ''}`}>
      <span className="sr-only">{statusWord(w)}</span>
    </span>
  );
}

/** The word conveys the state even when color and motion are unavailable. */
export function StateLabel({ label, className = '' }: { label: StatusLabel; className?: string }) {
  return <span className={`pill state-label ${className}`} data-tone={statusTones[label]}>{label}</span>;
}

/** In a sidebar's row: the words, or where they'd cut the title a "?" in their place (site-theme.css). */
const NEEDS_YOU = (
  <span className="need-label" title="Needs you">
    <span className="need-word">Needs you</span>
    <span className="need-mark" aria-hidden>?</span>
  </span>
);

/**
 * A session's one mark in a list, at the row's end: never a dot and a pill and a word. Nothing
 * while idle; the moving ring and its time while working; a green dot when it finished and you
 * haven't looked; the filled pink "needs you" (`dense`, a sidebar's row: a smaller label); and a
 * quiet word for what a dot can't say (limited, offline). The words are always there for a screen reader and on a pointer's rest.
 */
export function StatusMark({ w, pop = false, dense = false }: { w: Pick<Win, 'status' | 'agent' | 'limit' | 'runsOn' | 'busySince' | 'turnSince'>; pop?: boolean; dense?: boolean }) {
  const now = useNow();
  const word = statusWord(w);
  if (word === 'idle') return null;
  if (word === 'needs you') return dense ? NEEDS_YOU : <StatusPill w={w} />;
  if (word === 'limited' || word === 'offline') return <span className="status-word" data-tone={statusTones[word]}>{word}</span>;
  const since = word === 'working' ? workingSince(w) : null;
  return (
    <span className={since ? 'status-mark timed' : 'status-mark'} title={word === 'working' ? undefined : word}>
      {/* Called, not mounted: one component a row, not two (test/ui/speed.test.ts). */}
      {StatusDot({ w, pop })}
      {since ? <time className="working-time" title="Time working">{lasted(now / 1000 - since)}</time> : null}
    </span>
  );
}

/** One component, not two: a patch redraws a pill for every session on screen (test/ui/speed.test.ts). */
export function StatusPill({ w }: { w: Pick<Win, 'status' | 'agent' | 'limit' | 'runsOn'> }) {
  const label = statusWord(w);
  // Idle is the absence of a mark: a row, a header or a card with nothing to say says nothing.
  if (label === 'idle') return null;
  return <span className={`pill state-label ${statusClass(w)}`} data-tone={statusTones[label]}>{label}</span>;
}

/** A pointer to the tray. The message body stays in the conversation. `dense`, a sidebar's row: the number, its word on a pointer's rest. */
export function QueueCount({ count, dense = false }: { count: number; dense?: boolean }) {
  if (count <= 0) return null;
  return <span className="queue-count" title={dense ? `${count} queued` : undefined}><Icon name="queue" size={14} /><span><span data-rolls="">{count}</span>{dense ? <span className="sr-only"> queued</span> : ' queued'}</span></span>;
}
