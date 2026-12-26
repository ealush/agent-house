import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { HostApi, JobsState } from '../api.ts';
import { landing, mayAnswer, useSettling } from '../askGuard.ts';
import { DecisionCard } from '../DecisionCard.tsx';
import { keyboardFirst } from '../hardwareKeyboard.ts';
import { offered, useLate, withLate } from '../ownAnswers.ts';

/**
 * What this session asks you itself, at the foot of its conversation: the Inbox's cards, oldest first. Answered here or
 * there, they go in both. None takes the keyboard or a key of its own, and what you write in the box is no answer to them.
 * One that was over before your answer got there says so in its place (ownAnswers.ts); your own words go in the box, if that's empty.
 */
export function AskedHere({ uid, open, client, onReply }: { uid: string; open: JobsState['waiting']; client: HostApi; onReply: () => void }) {
  // The card the keyboard was in: once that one is gone the keyboard goes back to the box, not to the page.
  const held = useRef<string | null>(null);
  const late = useLate().filter((l) => l.d.from?.uid === uid);
  const cards = withLate(open, late).filter((d) => d.from?.uid === uid).sort((a, b) => (a.askedAt ?? 0) - (b.askedAt ?? 0));
  const ids = cards.map((d) => d.runId).join(' ');
  const lost = late.map((l) => l.d.runId).join(' ');
  useLayoutEffect(() => {
    // Not to the box: a second Enter there would send the words that have just come back to it.
    if (held.current && lost.split(' ').includes(held.current) && !document.activeElement?.closest('.asks-you')) document.querySelector<HTMLElement>(`.asks-you[data-asks="${CSS.escape(held.current)}"] .card-title`)?.focus({ preventScroll: true });
  }, [lost]);
  useEffect(() => {
    for (const l of late) if (l.sent && !l.picked && !l.offered) offered(l.d.runId, !window.dispatchEvent(new CustomEvent('ah:give-back', { cancelable: true, detail: { uid, text: l.words } })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lost, uid]);
  useLayoutEffect(() => {
    if (!held.current || ids.split(' ').includes(held.current)) return;
    held.current = null;
    if ((!document.activeElement || document.activeElement === document.body) && keyboardFirst()) onReply();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids]);
  return cards.map((d) => <Asked key={d.runId} d={d} client={client} held={held} late={late.some((l) => l.d.runId === d.runId)} />);
}

function Asked({ d, client, held, late }: { d: JobsState['waiting'][number]; client: HostApi; held: { current: string | null }; late: boolean }) {
  const [opened] = useState(() => performance.now());
  // As any card that comes by itself: no press for its first moment.
  const settling = useSettling(undefined, true).held;
  const landed = useRef(-Infinity);
  return (
    <div
      className="asks-you requests"
      data-asks={d.runId}
      data-late={late || undefined}
      inert={settling || undefined}
      onFocusCapture={() => {
        held.current = d.runId;
        landed.current = landing();
      }}
      onBlurCapture={({ target, currentTarget }) => {
        // Left by you, not because its answer is on its way.
        requestAnimationFrame(() => {
          if (held.current === d.runId && target.isConnected && !target.matches(':disabled') && !currentTarget.contains(document.activeElement)) held.current = null;
        });
      }}
      onClickCapture={(e) => {
        if (mayAnswer(opened, landed.current)) return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <DecisionCard d={d} client={client} here />
    </div>
  );
}
