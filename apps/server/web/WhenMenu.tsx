import { useEffect, useRef, useState } from 'react';
import { elapsed } from './activity.ts';
import { Icon } from './icons.tsx';
import { focusFirst } from './rove.ts';

/** What stopping the turn cuts off, in the words of what it's doing now ("Editing src/x.ts", or the command that runs). */
export function cutsOff(detail: string | null | undefined): string {
  const doing = detail?.split('\n')[0].trim();
  if (!doing || /^(?:Subagent|Asking): /.test(doing)) return 'It stops what it’s doing';
  return /^[A-Z][a-z]+ing\s/.test(doing) ? `It stops ${doing[0].toLowerCase()}${doing.slice(1)}` : `It stops ${doing}`;
}

/** When your words go to an agent at work: once its turn is over, or now, which stops the turn. Over the words, the choice made nearest to them. */
export function WhenMenu({ now, since, detail, touch, onPick }: { now: boolean; /** When the turn began (ms). */ since: number; detail: string | null | undefined; touch: boolean; onPick: (now: boolean) => void }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const list = useRef<HTMLDivElement>(null);
  // Its code can come after the popover has looked for its current line. Not before that has noted where the keyboard was, to give it back.
  useEffect(() => {
    if (touch) return;
    const id = requestAnimationFrame(() => {
      if (list.current?.contains(document.activeElement)) return;
      const on = list.current?.querySelector<HTMLElement>('[aria-checked="true"]');
      if (on) on.focus();
      else focusFirst(list.current);
    });
    return () => cancelAnimationFrame(id);
  }, []);
  const row = (is: boolean, icon: string, name: string, says: string) => (
    <button type="button" role="menuitemradio" aria-checked={now === is} className="box-row" onClick={() => onPick(is)}>
      <Icon name={icon} size={18} />
      <span className="box-row-said">
        <strong>{name}</strong>
        <span title={says}>{says}</span>
      </span>
      {now === is && <span className="check"><Icon name="check" size={18} /></span>}
    </button>
  );
  return (
    <div ref={list} className="box-rows">
      {row(true, 'stop', 'Stop and send now', cutsOff(detail))}
      {row(false, 'clock', 'After this turn', `It has been at it for ${elapsed(Math.max(0, Math.floor((Date.now() - since) / 1000)))}`)}
    </div>
  );
}
