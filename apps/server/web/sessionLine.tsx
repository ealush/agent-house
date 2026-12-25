// The one line under a session's title, wherever a list shows it (the switcher, the
// pane chooser, the Inbox, the sidebar, History), by the app's rule (SessionSnippet.swift),
// as a chat list shows a conversation's last message: what it asks while it waits on you;
// else text left in its box, "Draft: …"; else its usage limit; else the last thing said
// ("You: …" for yours), never the last tool it ran; else, only while it works, what it's
// doing. With none of those, which agent and model it is. Ended ones say so. The project leads only when
// the list isn't already grouped by project, the host only with several hosts,
// or when the session runs on one joined to this one (machines.ts).
// Commands read as code, everything else as words.
import { Children, Fragment, isValidElement, type ReactNode } from 'react';
import type { HistoryItem, Win } from './api.ts';
import { look, shortModel } from './agents.ts';
import { CUT_LINE, gist, readAsk } from './askView.ts';
import { machineName, machineNote } from './machines.ts';

/** `status`: its status is in words beside the line, which says when its machine is away. */
type Where = { project?: boolean; host?: boolean; status?: boolean };

const join = (parts: ReactNode[]): ReactNode => (
  <>
    {parts
      .filter((p) => p !== null && p !== undefined && p !== '')
      .map((p, i) => (
        <Fragment key={i}>
          {i > 0 && ' · '}
          {p}
        </Fragment>
      ))}
  </>
);

/** A detail line that is a command ("$ pnpm test") reads as code; anything else as words. */
function detailNode(detail: string): ReactNode {
  return detail.startsWith('$ ') ? (
    <span key="d" className="mono">
      {detail}
    </span>
  ) : (
    detail
  );
}

/** A line that stops on a colon ("Two findings worth fixing first:") goes on below it: in a list it trails off. */
const ending = (text: string) => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.endsWith(':') ? `${t.slice(0, -1)}…` : t;
};

function asking(w: Win): ReactNode {
  const ask = readAsk(w.ask!, w.detail);
  if (ask.cut) return CUT_LINE;
  if (ask.command)
    return (
      <span key="a">
        Wants to run{' '}
        <span className="mono" key="c">
          {ask.command}
        </span>
      </span>
    );
  const what = gist(ask);
  if (what) return <span className="mono" key="a">{what}</span>;
  return ask.question ?? ask.kind;
}

/**
 * What the session asks, has waiting in its box, or last said: the line a list shows under its
 * title. `open`: it's on screen beside the list, its box in view, so its draft isn't news there.
 * Null when there's nothing to say.
 */
export function snippet(w: Win, open = false): ReactNode {
  if (w.status === 'waiting' && w.ask) return asking(w);
  // What it asks still leads; whatever you'd started to say comes next.
  if (!open && w.draft?.text.trim())
    return (
      <span key="draft">
        <span className="draft-label">Draft:</span> {ending(w.draft.text)}
      </span>
    );
  if (w.limit && w.status !== 'busy') return w.limit;
  if (w.reply?.text.trim()) return ending(w.reply.role === 'user' ? `You: ${w.reply.text}` : w.reply.text);
  // A host without last messages, or an agent without a transcript: what it's doing, only while it's doing it.
  if ((w.status === 'busy' || w.status === 'waiting') && w.detail) return detailNode(w.detail);
  return null;
}

/** A line's words alone, for a tooltip. */
export const lineText = (node: ReactNode): string =>
  Children.toArray(node)
    .map((n) => (isValidElement<{ children?: ReactNode }>(n) ? lineText(n.props.children) : String(n)))
    .join('');

/** Its line asks something of you (its question, a draft you left, its limit): shown even where quiet rows are one line. */
export function waitsOnYou(w: Win, open = false): boolean {
  return (w.status === 'waiting' && !!w.ask) || (!open && !!w.draft?.text.trim()) || (!!w.limit && w.status !== 'busy');
}

function doing(w: Win, open: boolean): ReactNode {
  const said = snippet(w, open);
  if (said !== null) return said;
  if (w.panes > 1) return `${w.panes} panes`;
  return join([w.agent ? look(w.agent).name : 'Shell', shortModel(w.model)]);
}

/** A live session's line. `open`: the session is on screen beside the list. */
export function sessionLine(w: Win, where: Where = {}, open = false): ReactNode {
  return join([(where.status ? machineName : machineNote)(w, !!where.host), where.project ? w.project : null, doing(w, open)]);
}

/** A past conversation's line: which agent and model, where, and that it ended. */
export function historyLine(h: HistoryItem, where: Where = {}): ReactNode {
  return join([
    machineNote(h, !!where.host),
    where.project ? h.project : null,
    look(h.harness).name,
    shortModel(h.model),
    h.moving ? `moving to ${h.moving.to}…` : h.interrupted ? (h.interrupted.midTurn ? 'interrupted mid-turn' : 'interrupted') : h.kind === 'ended' ? 'ended' : null,
    h.worktree ? '⎇ worktree' : null,
    h.fork ? `⑂ fork of ${h.fork.parentTitle}` : null,
    h.continued?.kind === 'migration' ? `↪ from ${h.continued.fromHost ?? 'another host'}` : h.continued && h.continued.kind !== 'fork' ? `↪ from ${look(h.continued.fromHarness).name}` : null,
    h.moved ? `→ moved to ${h.moved.host}` : null,
  ]);
}
