// A registered outside agent's name, kept tiny for the first load: in a conversation or
// the queue it opens the agent's page, which loads on first use (OutsideAgents.tsx).
import { Suspense, useState, type ReactNode } from 'react';
import { lazyRetry } from './hostReach.ts';
import type { MessageFrom } from '../server/feed/schema.ts';

const Page = lazyRetry(() => import('./OutsideAgents.tsx').then((m) => ({ default: m.OutsideAgentPage })));

/** A registered name: opens the agent's page. Beside it, quietly, what it is. */
export function OutsideName({ from, base = '', children }: { from: MessageFrom; base?: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="outside-name" title={`Open ${from.claims ?? 'this outside agent'}`} onClick={() => setOpen(true)}>
        {children ?? <b>{from.claims}</b>}
      </button>
      {open && (
        <Suspense fallback={null}>
          <Page from={from} base={base} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}
