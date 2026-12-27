import type { HTMLAttributes } from 'react';
import type { Win } from './api.ts';
import { AgentLogo } from './logos.tsx';

/** A session, in a list and by its title: its agent's sign, and a ring for what it's at: pink while it needs you, turning while it works. */
export function SessionMark({ w, className = '', ...rest }: { w: Pick<Win, 'agent' | 'status'> } & HTMLAttributes<HTMLSpanElement>) {
  return (
    <span {...rest} className={`session-disc ${className}`} data-is={w.status === 'waiting' ? 'needs' : w.status === 'busy' ? 'works' : undefined}>
      <AgentLogo id={w.agent} size={20} />
    </span>
  );
}
