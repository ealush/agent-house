import type { Win } from './api.ts';
import { AgentLogo } from './logos.tsx';

/** A session in a list: its agent's sign, and a ring for what it's at: pink while it needs you, turning while it works. */
export function SessionMark({ w }: { w: Pick<Win, 'agent' | 'status'> }) {
  return (
    <span className="session-disc" data-is={w.status === 'waiting' ? 'needs' : w.status === 'busy' ? 'works' : undefined}>
      <AgentLogo id={w.agent} size={20} />
    </span>
  );
}
