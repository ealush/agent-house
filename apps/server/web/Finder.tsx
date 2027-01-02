import { useEffect, useRef } from 'react';
import { look } from './agents.ts';
import type { ReviewState, Win } from './api.ts';
import { Icon } from './icons.tsx';
import { AgentLogo } from './logos.tsx';
import { PullGlyph } from './PullGlyph.tsx';
import { standing, usePullStand } from './pullStands.ts';
import { reviewOf } from './reviewLinks.ts';
import { sessionLine } from './sessionLine.tsx';
import { StatusDot } from './states.tsx';
import type { Item, Trigger } from './Suggest.tsx';

const NAMES = { slash: 'Commands', session: 'Sessions and reviews', file: 'Files' };

/**
 * What "@", "#" and "/" find, on the message box: two lines each, so nothing is cut to fit beside its name, and the best
 * one at the foot, nearest your words, where it stays as the others go. The words keep the keyboard (useCompletionPicker).
 */
export function Finder({ items, index, onPick, kind, id, optionId, sessions, reviews, stands, project, query }: { items: Item[]; index: number; onPick: (i: number) => void; kind: Trigger['kind']; id: string; optionId: (i: number) => string; sessions?: Win[]; reviews: ReviewState | null; /** This host can say how a pull request stands. */ stands: boolean; /** Where this session works: another's place is named. */ project?: string | null; /** What is typed after the trigger. A live list for the same query (sessions changing under #) does not scroll. */ query: string }) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    // Typing replaces the rows while the highlight stays on the first. Scroll
    // follows that, not a refresh of the same query: # rebuilds its rows
    // whenever a session changes, and a scrolled list stays where it was.
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [index, kind, query]);
  return (
    <ul ref={list} id={id} className="suggest finder" role="listbox" aria-label={NAMES[kind]}>
      {items.map((it, i) => {
        const w = kind === 'session' ? sessions?.find((s) => `#${s.uid} ` === it.value) : undefined;
        const review = kind === 'session' && !w ? reviewOf(it.value.trim(), location.origin) : null;
        const repo = review?.pr ? reviews?.branches.find((b) => b.stackId === review.stack && b.pr === review.pr)?.repo : undefined;
        return (
          <li
            key={it.value}
            id={optionId(i)}
            role="option"
            aria-selected={i === index}
            className={`box-row ${i === index ? 'on' : ''}`}
            // Keep focus in the text box: a mousedown would steal it before the click.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(i)}
          >
            {repo ? <Pull item={it} repo={repo} number={review!.pr!} stands={stands} /> : (
              <>
                {w ? <span className="finder-mark chip" style={{ '--agent': look(w.agent).color } as React.CSSProperties}><AgentLogo id={w.agent} /></span> : <span className="finder-mark"><Icon name={kind === 'slash' ? 'terminal' : kind === 'file' ? 'files' : 'pull'} size={18} /></span>}
                <Said item={it} mono={kind === 'slash'}>{w ? sessionLine(w, { project: w.project !== project }) : it.detail}</Said>
                {w && <StatusDot w={w} />}
              </>
            )}
            {i === index && <span className="suggest-enter" aria-hidden>↵</span>}
          </li>
        );
      })}
    </ul>
  );
}

function Said({ item, mono, beside, children }: { item: Item; mono?: boolean; beside?: string; children: React.ReactNode }) {
  const name = <strong className={`suggest-label ${mono ? 'mono' : ''}`} dir="auto">{item.label}</strong>;
  return (
    <span className="box-row-said">
      {beside === undefined ? name : <span className="finder-name">{name}<span dir="auto">{beside}</span></span>}
      {children && <span className="suggest-detail" dir="auto">{children}</span>}
    </span>
  );
}

/** One layer of a stack: which it is, and of what, from the first moment. What the host says of it later (its title,
 *  how it stands) comes beside that, in a place kept free: no word you're reading or pressing changes. */
function Pull({ item, repo, number, stands }: { item: Item; repo: string; number: number; stands: boolean }) {
  const [seen, word] = usePullStand(stands ? { repo, number } : null);
  const now = word && word !== 'none' && word !== 'silent' ? word : null;
  const at = now && standing(now);
  return (
    <>
      <span ref={seen} className={`finder-mark ${at ? `is-${at.mark}` : ''}`}>{at ? <PullGlyph mark={at.mark} size={16} /> : <Icon name="pull" size={18} />}</span>
      <Said item={item} beside={now && !item.detail?.endsWith(` · ${now.title}`) ? now.title : ''}>{item.detail}</Said>
      {stands && <span className="finder-stands"><span>{at?.words}</span></span>}
    </>
  );
}
