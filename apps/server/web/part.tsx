import { memo, useEffect, useSyncExternalStore, type ComponentProps, type ComponentType, type ReactNode } from 'react';
import { AGAIN_MS, hostUp, quietly } from './hostReach.ts';
import { Icon } from './icons.tsx';
import { whenIdle } from './idle.ts';

type Own = {
  /** Stands there until the part is here, and for good if it never comes. */
  meanwhile?: ReactNode;
  /** What you opened, by its class: it says there that it couldn't load, with Try again. */
  sorry?: string;
  /** It couldn't load: nothing of it is there to say so. */
  onMissing?: () => void;
};

/**
 * A part of something in use (the message box), fetched once the page is idle, or with `ahead` false when it's first shown. One
 * that doesn't come is asked for again, ever more seldom, and is never the page's trouble: not its one error boundary's, and no
 * reason to load it again under your hands.
 */
export function partOf<T extends ComponentType<any>>(load: () => Promise<T>, ahead = true) {
  let here: T | null = null;
  let is: 'coming' | 'missing' | 'again' = 'coming';
  let asking = false;
  /** You pressed Try again while a try was on its way. */
  let once = false;
  const heard = new Set<() => void>();
  const tell = (now: typeof is) => {
    is = now;
    heard.forEach((f) => f());
  };
  const fetch = async (pressed = false) => {
    if (here || asking) return void (once = pressed || once);
    asking = true;
    once = false;
    here = (await quietly(load).catch(() => null)) ?? null;
    // The button goes: what you opened keeps the keys.
    if (here) document.activeElement?.closest('.picker-missing')?.closest<HTMLElement>('[tabindex]')?.focus({ preventScroll: true });
    // With the host out of reach it isn't missing, it's waited for.
    const now = here || (await hostUp()) ? 'missing' : 'coming';
    asking = false;
    // That one may have failed before you pressed: yours is made now, and it goes on saying so.
    if (once && !here) return void fetch();
    tell(now);
  };
  const use = () => useSyncExternalStore((f) => (heard.add(f), () => void heard.delete(f)), () => here ?? is);
  if (ahead && typeof window !== 'undefined') whenIdle(() => void fetch());
  const Part = memo(({ meanwhile, sorry, onMissing, ...props }: Own & ComponentProps<T>) => {
    const Is = use();
    useEffect(() => {
      if (here) return;
      if (onMissing) is = 'coming';
      let wait = AGAIN_MS;
      let timer = 0;
      const ask = () => {
        clearTimeout(timer);
        if (here) return;
        void fetch();
        timer = window.setTimeout(ask, (wait *= 2));
      };
      ask();
      addEventListener('ah:host-back', ask);
      return () => (clearTimeout(timer), removeEventListener('ah:host-back', ask));
    }, []);
    useEffect(() => void (is === 'missing' && !here && onMissing?.()), [Is]);
    if (typeof Is !== 'string') return <Is {...(props as ComponentProps<T>)} />;
    if (!sorry || Is === 'coming') return meanwhile;
    return (
      <div className={`${sorry} picker-missing`} role="alert">
        <span>This couldn’t load.</span>
        <button type="button" className="btn small" onClick={() => (tell('again'), void fetch(true))}>{Is === 'again' ? 'Trying…' : 'Try again'}</button>
      </div>
    );
  });
  return Object.assign(Part, { use });
}

/** What stands for the parts with your words and files: each by its name, to put in the box (`onUse`) or take away. */
export const Plain = <T,>({ of, name, onUse, onDrop }: { of: T[]; name: (it: T) => string; onUse?: (it: T) => void; onDrop: (it: T) => void }) => (
  <div className="composer-files">
    {of.map((it, i) => (
      <div key={i} className="composer-file">
        <button type="button" className="composer-file-open composer-file-name" disabled={!onUse} onClick={() => onUse?.(it)}>{name(it)}</button>
        <button type="button" className="composer-file-remove" aria-label={`Remove ${name(it)}`} onClick={() => onDrop(it)}>
          <Icon name="close" size={12} />
        </button>
      </div>
    ))}
  </div>
);
