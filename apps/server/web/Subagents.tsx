// The agents a session's agent spawned (server/subagents, docs/spec/16-subagents.md): a pill
// in the session's header while it has any, and a dialog with their tree beside the chosen
// one's conversation, read through the same GUI surface an ended session's is. Read-only:
// no harness lets a message or a stop reach one child of a running agent.
import type { Win } from './api.ts';
import type { SubagentSummary } from '../server/subagents/model.ts';
import { lazyPage } from './hostReach.ts';
import { whenIdle } from './idle.ts';

export const SubagentsDialog = lazyPage(() => import('./SubagentsDialog.tsx').then((m) => ({ default: m.SubagentsDialog })));
if (typeof window !== 'undefined') whenIdle(SubagentsDialog.fetch);

/** What the pill says: what's working, else what's done. Counts cover every level below. */
export function subagentsLabel(s: SubagentSummary): string {
  if (s.active > 0) return `${s.active} active`;
  const stopped = s.total - s.completed - s.failed;
  const parts = [s.completed ? `${s.completed} done` : '', s.failed ? `${s.failed} failed` : '', stopped && (s.completed || s.failed) ? `${stopped} stopped` : ''].filter(Boolean);
  return parts.join(' · ') || String(s.total);
}

/** On a phone (`short`) it's the mark and one number, how many work or, with none at it, how many there were: the room is the title's. */
export function SubagentsPill({ w, short, onOpen }: { w: Win; short?: boolean; onOpen: () => void }) {
  const s = w.subagents;
  if (!s?.total) return null;
  return (
    <button className={`pill subagents-pill${s.active ? ' busy' : ''}`} onClick={onOpen} title="Show the agents it spawned" aria-label={`Subagents, ${subagentsLabel(s)}`}>
      <span aria-hidden>⑃</span> {short ? s.active || s.total : `Subagents · ${subagentsLabel(s)}`}
    </button>
  );
}
