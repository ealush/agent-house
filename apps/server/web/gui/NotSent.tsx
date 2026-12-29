import CopyDetailsButton from '../CopyDetails.tsx';
import { copyable } from '../refusal.ts';
import { Icon } from '../icons.tsx';
import type { Words } from '../words.ts';
import { UserText } from './router.tsx';

/** What the message box does with one of these: it holds how a message is sent, changed and let go (Composer.tsx). */
export type Kept = { uid: string; id: string; act: 'again' | 'change' | 'drop' };

/** Whether the last of a session's is out of sight. */
export type KeptAside = { uid: string; aside: boolean };

/** Your messages that couldn't go, where they'd stand: an outline, not yet said. Nothing sends them again by itself. */
export function NotSent({ uid, failed }: { uid: string; failed: Words[] }) {
  const does = (id: string | undefined, act: Kept['act']) => () => id && window.dispatchEvent(new CustomEvent<Kept>('ah:kept', { detail: { uid, id, act } }));
  return failed.map((f) => (
    <div key={f.id} className="msg user not-sent" data-kept={f.id} tabIndex={-1}>
      <div className="bubble"><UserText text={f.text} mine /></div>
      <div className="not-sent-acts" role="group" aria-label="A message that wasn’t sent">
        <span className="not-sent-said" role="status" title={f.maybe && !f.named ? 'Check the conversation before sending it again.' : undefined}>
          {f.maybe ? 'May have been sent' : f.asked ? 'Not sent: it asked something since' : 'Not sent'}
        </span>
        <button type="button" className="btn ghost" onClick={does(f.id, 'again')}>Send again</button>
        <button type="button" className="btn ghost" onClick={does(f.id, 'change')}>Change it</button>
        {copyable(f.refusal) && <CopyDetailsButton failure={{ where: 'message', at: f.refusal!.at, status: f.refusal!.status, code: f.refusal!.code }} />}
        <button type="button" className="icon-btn small" aria-label="Delete unsent message" title="Delete it" onClick={does(f.id, 'drop')}><Icon name="close" size={14} /></button>
      </div>
    </div>
  ));
}
