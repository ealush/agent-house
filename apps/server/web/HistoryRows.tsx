import { useContext, useRef, useState } from 'react';
import { SessionActionsContext, usePressMenu } from './PressMenu.tsx';
import { SESSION_THERE } from './machines.ts';
import { commandLabel } from './shortcuts.ts';
import { Swipe } from './Swipe.tsx';
import type { HistoryItem } from './api.ts';
import { Icon } from './icons.tsx';
import { age, look } from './agents.ts';
import { AgentLogo } from './logos.tsx';
import { AhMenu, type MenuAction } from './AhMenu.tsx';
import { historyLine } from './historyLine.tsx';

/**
 * Ended and saved conversations from every host, as rows; one tap resumes on the host that
 * has it (Search lists them, web/SearchView.tsx). A row's Fork, Move and Hide are its
 * buttons on a desktop, behind ··· on a touch screen, under a held finger, and a swipe.
 */
export function HistoryRows({ items, multiHost, canMoveAnywhere, onResume, onForget, onFork, onMove, touch = false, narrow = false }: { items: HistoryItem[]; multiHost: boolean; /** Another host is online to move to. */ canMoveAnywhere: boolean; onResume: (h: HistoryItem) => void; onForget: (h: HistoryItem) => void; onFork?: (h: HistoryItem) => void; onMove?: (h: HistoryItem) => void; touch?: boolean; narrow?: boolean }) {
  // Touch: the row itself resumes (like any list on a phone), and Fork and
  // Hide wait behind ··· so the title keeps the width.
  const [menuFor, setMenuFor] = useState<string | null>(null);
  // A finger held on a row: Resume, Fork, Hide, as iOS lists open a menu (PressMenu.tsx).
  const press = usePressMenu();
  const actions = useContext(SessionActionsContext);
  const movable = actions?.movable;
  return (
    <ul className="rows history-list">
      {press.menu}
      {items.map((h) => {
        const { color } = look(h.harness);
        const key = `${h.host}:${h.ref}`;
        const canFork = !!onFork && !!actions?.works(h, SESSION_THERE) && (h.harness === 'claude' || h.harness === 'codex' || h.harness === 'muse');
        // To a machine of this House, which takes the session with it; or to a peer, which gets a copy.
        const toMachine = h.kind === 'ended' && !h.moved && !!movable?.(h.host, h.harness);
        const canMove = !!onMove && (toMachine || (canMoveAnywhere && !h.runsOn && h.kind === 'ended' && !h.moved && (h.harness === 'claude' || h.harness === 'codex' || h.harness === 'muse')));
        const moveLabel = toMachine ? commandLabel('move-machine') : 'Move to another host…';
        const open = menuFor === key;
        return (
          <li key={key} className={open ? 'open' : undefined}>
            <Swipe
              actions={h.moving ? [] : [
                ...(canFork ? [{ label: 'Fork', icon: 'fork' as const, run: () => onFork?.(h) }] : []),
                { label: 'Hide', icon: 'close', tone: 'danger', run: () => onForget(h) },
              ]}
            >
              <div
                className={`row quiet history-row ${touch ? 'tap' : ''}`}
                style={{ '--agent': color } as React.CSSProperties}
                {...press.bind(() => h.moving ? [] : [
                  { label: h.interrupted ? 'Restore' : 'Resume', icon: 'reload', run: () => onResume(h) },
                  ...(canFork ? [{ label: 'Fork…', icon: 'fork' as const, run: () => onFork?.(h) }] : []),
                  ...(canMove ? [{ label: moveLabel, icon: 'reload' as const, run: () => onMove?.(h) }] : []),
                  { label: 'Hide', icon: 'close', danger: true, run: () => onForget(h) },
                ])}
                onClick={
                  touch
                    ? (e) => {
                        if (h.moving || (e.target as HTMLElement).closest('button, .menu')) return;
                        onResume(h);
                      }
                    : undefined
                }
                onKeyDown={(e) => {
                  // Up and down move between conversations (the Resume buttons).
                  // Left and right reach Fork and Hide on this row.
                  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
                  const buttons = [...e.currentTarget.querySelectorAll('button')];
                  const i = buttons.findIndex((b) => b === e.target || b.contains(e.target as Node));
                  const next = buttons[i + (e.key === 'ArrowRight' ? 1 : -1)];
                  if (i < 0 || !next) return;
                  e.preventDefault();
                  next.focus();
                }}
              >
                <span className="chip">
                  <AgentLogo id={h.harness} />
                </span>
                <span className="stack">
                  <span className="name" title={h.title}>
                    {h.title}
                  </span>
                  <span className="sub">
                    {historyLine(h, { project: true, host: multiHost })}
                  </span>
                </span>
                <span className="when">{age(h.at)}</span>
                {/* On its way to another machine: nothing to do with it until it's there. */}
                {h.moving ? null : touch ? (
                  <HistoryMenu
                    h={h}
                    open={open}
                    narrow={narrow}
                    onOpenChange={(o) => setMenuFor(o ? key : null)}
                    items={[
                      { id: 'resume', label: h.interrupted ? 'Restore' : 'Resume', onAction: () => onResume(h) },
                      ...(canFork ? [{ id: 'fork', label: 'Fork…', onAction: () => onFork?.(h) }] : []),
                      ...(canMove ? [{ id: 'move', label: moveLabel, onAction: () => onMove?.(h) }] : []),
                      { id: 'hide', label: 'Hide', danger: true, onAction: () => onForget(h) },
                    ]}
                  />
                ) : (
                <span className="row-actions">
                  <button className="btn small resume" onClick={() => onResume(h)} title={h.interrupted ? 'Resume it in its conversation; if it was working, tell it where it stopped' : undefined}>
                    {h.interrupted ? 'Restore' : 'Resume'}
                  </button>
                  {canFork && (
                    <button className="btn small ghost" onClick={() => onFork(h)}>
                      Fork
                    </button>
                  )}
                  {canMove && (
                    <button className="btn small ghost" onClick={() => onMove?.(h)}>
                      Move
                    </button>
                  )}
                  <button className="icon-btn small" title="Hide" onClick={() => onForget(h)}>
                    <Icon name="close" size={14} />
                  </button>
                </span>
                )}
              </div>
            </Swipe>
          </li>
        );
      })}
    </ul>
  );
}

/** A row's ··· on a touch screen (AhMenu): a dropdown on an iPad, an action sheet on a phone. */
function HistoryMenu({ h, open, narrow, onOpenChange, items }: { h: HistoryItem; open: boolean; narrow: boolean; onOpenChange: (open: boolean) => void; items: MenuAction[] }) {
  const more = useRef<HTMLButtonElement>(null);
  return (
    <span className="row-actions">
      <button ref={more} className="icon-btn small" aria-label={`More for ${h.title}`} aria-expanded={open} onClick={() => onOpenChange(!open)}>
        <Icon name="more" size={16} />
      </button>
      <AhMenu label={h.title} trigger={more} open={open} onOpenChange={onOpenChange} sheet={narrow} items={items} className="row-menu" />
    </span>
  );
}
