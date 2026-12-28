// A session's setup in its header (docs/spec/18-checkouts.md, CHK-7): that it runs, how it went, and the rest of it
// under the header. Few sessions have any to tell of, so it isn't the first screen's: it comes in New session's file.
import { useEffect, useRef, useSyncExternalStore, type RefObject } from 'react';
import type { HostApi, Win } from './api.ts';
import { SetupNote } from './SetupNote.tsx';
import { setupOf, type SetupSays } from './setupSays.ts';
import { StatusDot } from './states.tsx';
import { WorkingTime } from './WorkingTime.tsx';

const saysOf = (w: Win) => setupOf(w.setup, w.agent && w.agent !== 'shell' ? 'agent' : 'session');

/** The ones you've put away, by session and the run they're about: the next one that fails is said again. */
const AWAY_KEY = 'ah.setupAway';
const away = (): string[] => {
  try {
    const kept = JSON.parse(localStorage.getItem(AWAY_KEY) ?? '[]');
    return Array.isArray(kept) ? kept.filter((k) => typeof k === 'string') : [];
  } catch {
    return [];
  }
};
const keyOf = (w: Win) => `${w.uid}:${w.setup?.at ?? 0}`;

/** The one you opened or put away last, on this page. `pressed`: just now, so the keyboard goes along. */
let put: { key: string; open: boolean; pressed: boolean } | null = null;
const told = new Set<() => void>();
const listen = (f: () => void) => (told.add(f), () => void told.delete(f));

/** Whether the rest of it is open under the header: a failure by itself until it's put away, anything else when it's asked for. */
const openOf = (w: Win, says: SetupSays) => (put?.key === keyOf(w) ? put.open : !!says.failed && !away().includes(keyOf(w)));

function turn(w: Win, open: boolean) {
  const key = keyOf(w);
  put = { key, open, pressed: true };
  const others = away().filter((k) => k !== key);
  try {
    localStorage.setItem(AWAY_KEY, JSON.stringify(open ? others : [...others, key].slice(-50)));
  } catch {
    // Full or not allowed: put away in this page alone.
  }
  told.forEach((f) => f());
}

/** What you pressed goes as the other comes: the keyboard is in that one then, not nowhere. */
function useFollows(at: RefObject<HTMLElement | null>, shown: boolean) {
  useEffect(() => {
    if (!shown || !put?.pressed) return;
    put.pressed = false;
    if (document.activeElement === document.body) at.current?.focus({ preventScroll: true });
  }, [shown]);
}

/** In place of the session's state while its setup runs. */
const Running = ({ w, says }: { w: Win; says: SetupSays }) => (
  <span className="session-state" title={says.title}>
    <StatusDot w={w} />
    {says.says} <WorkingTime since={says.since!} />
  </span>
);

/** How it went, while the rest of it isn't open below, which says it too. */
function Pill({ w, says, narrow, shown }: { w: Win; says: SetupSays; narrow?: boolean; shown: boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  useFollows(button, shown);
  return shown && (
    <button ref={button} type="button" className={`${narrow ? 'session-review' : 'pill'} session-setup`} data-tone={says.failed ? 'failed' : undefined} aria-expanded={false} title={narrow ? undefined : says.title} onClick={() => turn(w, true)}>{says.says}</button>
  );
}

function Note({ client, w, says, onTerminal, refresh }: { client: HostApi; w: Win; says: SetupSays; onTerminal: () => void; refresh: () => void }) {
  const section = useRef<HTMLElement>(null);
  useFollows(section, true);
  return <SetupNote at={section} client={client} w={w} says={says} onTerminal={onTerminal} onClose={() => turn(w, false)} refresh={refresh} />;
}

/** Each of its places in a session. `held`: a phone's line has something else to say. */
type Place = { w: Win } & ({ at: 'state' } | { at: 'pill'; narrow: boolean; held: boolean } | { at: 'note'; client: HostApi; onTerminal: () => void; refresh: () => void });
export function Setup(p: Place) {
  const { w } = p;
  const says = saysOf(w);
  const open = useSyncExternalStore(listen, () => !!says && openOf(w, says));
  if (!says) return null;
  const over = says.since === undefined;
  if (p.at === 'state') return over ? null : <Running w={w} says={says} />;
  if (p.at === 'pill') return <Pill w={w} says={says} narrow={p.narrow} shown={over && !open && !(p.narrow && p.held)} />;
  return over && open ? <Note {...p} says={says} /> : null;
}
