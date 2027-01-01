import type { ConversationMark } from '../feed/landed.ts';
import type { ExternalDelivery } from './ledger.ts';

type Runtime = {
  alive: () => boolean;
  idle: () => boolean;
  blocked: () => Promise<boolean>;
  mark: () => Promise<ConversationMark | null>;
  landed: (mark: ConversationMark) => Promise<boolean>;
  paste: () => Promise<void>;
};

// Called under the target input lock. Never takes an answer branch, never uses
// the ordinary queue's timeout for unreadable screens or its mid-turn path.
export async function deliverExternal(item: ExternalDelivery, rt: Runtime): Promise<'confirmed' | 'wait' | 'refused'> {
  if (item.mark) return await rt.landed(item.mark) ? 'confirmed' : 'wait';
  if (!rt.alive()) return 'refused';
  if (!rt.idle() || await rt.blocked()) return 'wait';
  const mark = await rt.mark();
  if (!mark || mark.unread || !rt.idle() || await rt.blocked()) return 'wait';
  if (!rt.alive() || !await item.claim(mark)) return 'refused';
  if (!rt.alive() || !rt.idle() || await rt.blocked()) return 'refused';
  if (!await item.authorized() || !rt.alive() || !rt.idle()) return 'refused';
  await rt.paste();
  return 'wait';
}
