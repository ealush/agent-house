import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Win } from './api.ts';
import { look } from './agents.ts';
import { AgentLogo } from './logos.tsx';
import { Icon } from './icons.tsx';
import { closeness, score } from './fuzzy.ts';
import { sessionLine } from './sessionLine.tsx';
import { StatusDot } from './states.tsx';
import { useCombobox } from './combobox.ts';
import { useHeldPick } from './heldPick.ts';
import { useStand } from './heldList.ts';
import { screenOver } from './paneFocus.ts';

// What goes in a new or replaced pane, chosen inside the pane itself (not a
// modal): your other sessions, a new shell, or a new session with options.
// Sessions already on screen are left out, so one tmux window is never shown
// twice (two viewers fight over its size). Type to filter, ↑↓ to move, Enter
// to choose, Esc to cancel.

type Row = { kind: 'win'; w: Win } | { kind: 'note'; key: string; title: string } | { kind: 'shell' } | { kind: 'new' };

export function PanePicker({
  windows,
  onScreen,
  replacing,
  focus,
  onChoose,
  onNewShell,
  onNewSession,
  onCancel,
  notes = [],
}: {
  /** Notes that can sit in a pane (the app's chooser lists them), those already shown left out. */
  notes?: Array<{ key: string; title: string }>;
  /** Live sessions in sidebar order. */
  windows: Win[];
  /** Keys already in a pane. */
  onScreen: string[];
  /** The session being replaced (Esc puts it back), or null for a new split. */
  replacing: Win | null;
  /** This pane has the keyboard: the filter takes focus. */
  focus: boolean;
  onChoose: (key: string) => void;
  onNewShell: () => void;
  onNewSession: () => void;
  onCancel: () => void;
}) {
  const [q, setQ] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  // Take the first keystroke before painting; waiting for compositing frames can
  // lose it on a busy glass surface. Reclaim after the neighbouring terminal mounts.
  useLayoutEffect(() => {
    if (!focus || screenOver()) return;
    input.current?.focus({ preventScroll: true });
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, [focus]);

  const others = windows.filter((w) => !onScreen.includes(w.key) || w.key === replacing?.key).filter((w) => w.key !== replacing?.key);
  const ranked = q.trim()
    ? others
        .map((w) => ({ w, near: closeness(q, w.title, `${w.title} ${w.project} ${look(w.agent).name}`), s: Math.max(score(q, w.title), score(q, `${w.project} ${look(w.agent).name}`) * 0.6) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.near - a.near || b.s - a.s)
        .map((x) => x.w)
    : others;
  // Sessions work, ask and finish while this is open: a row stays where you saw it until you type.
  const matched = useStand(ranked, (w) => w.key, q);
  const shownNotes = notes.filter((n) => !onScreen.includes(n.key));
  const notesMatched = q.trim()
    ? shownNotes
        .map((n) => ({ n, near: closeness(q, n.title, ''), s: score(q, n.title) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.near - a.near || b.s - a.s)
        .map((x) => x.n)
    : shownNotes;
  const rows: Row[] = [{ kind: 'shell' }, { kind: 'new' }, ...matched.map((w) => ({ kind: 'win' as const, w })), ...notesMatched.map((n) => ({ kind: 'note' as const, ...n }))];
  // Typed: on the first that matches, past the two that are always there; else on New shell.
  const keys = rows.map((r) => (r.kind === 'win' ? r.w.key : r.kind === 'note' ? r.key : r.kind));
  const { index: at, pick, step } = useHeldPick(keys, q, { first: q.trim() ? 2 : 0 });
  // A combobox to a screen reader, its current row kept in view (combobox.ts).
  const cb = useCombobox(at, rows.length, { label: 'Sessions' });

  const choose = (r: Row | undefined) => {
    if (!r) return;
    if (r.kind === 'win') onChoose(r.w.key);
    else if (r.kind === 'note') onChoose(r.key);
    else if (r.kind === 'shell') onNewShell();
    else onNewSession();
  };

  return (
    <div className="pane-picker">
      <header className="pane-picker-head">
        <div>
          <h3>{replacing ? 'Replace this pane' : 'Open in this pane'}</h3>
          <p className="hint">{replacing ? `Esc keeps ${replacing.title}.` : 'Esc closes this pane.'}</p>
        </div>
        <button className="btn ghost small" onClick={onCancel}>
          {replacing ? 'Keep it' : 'Close pane'}
        </button>
      </header>
      <input data-unsent="search"
        ref={input}
        className="pane-picker-filter"
        value={q}
        placeholder="Filter sessions…"
        enterKeyHint="go"
        aria-label="Filter sessions"
        {...cb.input}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') step(1);
          else if (e.key === 'ArrowUp') step(-1);
          else if (e.key === 'Home') pick(0);
          else if (e.key === 'End') pick(rows.length - 1);
          else if (e.key === 'Enter') choose(rows[at]);
          else if (e.key === 'Escape') {
            if (q) setQ('');
            else onCancel();
          } else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      <ul ref={list} className="pane-picker-list" {...cb.list}>
        {rows.map((r, idx) => {
          const on = idx === at;
          const common = { ...cb.option(idx), className: `pane-picker-row ${on ? 'on' : ''}`, onMouseMove: () => idx !== at && pick(idx), onClick: () => choose(r) };
          if (r.kind === 'shell')
            return (
              <li key="shell" {...common}>
                <span className="chip sm">
                  <Icon name="terminal" size={14} />
                </span>
                <span className="pane-picker-text">
                  <span className="name">New shell</span>
                  <span className="hint">In the same Space, right here</span>
                </span>
              </li>
            );
          if (r.kind === 'new')
            return (
              <li key="new" {...common}>
                <span className="chip sm">
                  <Icon name="plus" size={14} />
                </span>
                <span className="pane-picker-text">
                  <span className="name">New session…</span>
                  <span className="hint">Choose the agent, model and Space</span>
                </span>
              </li>
            );
          if (r.kind === 'note')
            return (
              <li key={r.key} {...common}>
                <span className="chip sm">
                  <Icon name="note" size={14} />
                </span>
                <span className="pane-picker-text">
                  <span className="name">{r.title}</span>
                  <span className="hint">Note</span>
                </span>
              </li>
            );
          const { color } = look(r.w.agent);
          return (
            <li key={r.w.key} {...common} style={{ '--agent': color } as React.CSSProperties}>
              <span className="chip sm">
                <AgentLogo id={r.w.agent} size={14} />
              </span>
              <span className="pane-picker-text">
                <span className="name">{r.w.title}</span>
                <span className="hint">{sessionLine(r.w, { project: true })}</span>
              </span>
              <StatusDot w={r.w} />
            </li>
          );
        })}
      </ul>
      {q.trim() && matched.length === 0 && notesMatched.length === 0 && <p className="pane-picker-empty hint">No other session matches “{q}”.</p>}
    </div>
  );
}
