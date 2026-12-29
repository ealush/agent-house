import { memo } from 'react';
import { offerUndo } from './ask.tsx';
import CopyDetailsButton from './CopyDetails.tsx';
import { copyable } from './refusal.ts';
import { clock, stamp } from './dates.ts';
import { Icon } from './icons.tsx';
import { SENDER_UNKNOWN } from './senderUnknown.ts';
import { uploadSummary } from './uploads.ts';
import { letGo, type Words } from './words.ts';

/** Words that aren't in the box because others are (words.ts): a line each over it, to use or let go (with an Undo). Not drawn again as you type. */
export const OtherWords = memo(function OtherWords({ others, onUse, swaps, started }: { others: Words[]; onUse: (w: Words) => void; /** The box has words too, which take their place here. */ swaps?: boolean; /** A New session's, that Start was pressed for. */ started?: (w: Words) => boolean }) {
  return others.map((o) => (
    <div key={`${o.at} ${o.text}`} className="failed-draft other-words" role="status">
      <span className="hint">{`${o.unknown ? SENDER_UNKNOWN : started?.(o) ? 'Was being started' : `From ${o.from ?? 'this device'}`}, ${Date.now() - o.at < 12 * 3600_000 ? clock(o.at) : stamp(o.at)}`}</span>
      <bdi>{uploadSummary(o.text)}</bdi>
      <button type="button" className="btn" onClick={() => onUse(o)}>
        {swaps ? 'Swap' : 'Use'}
      </button>
      <button type="button" className="icon-btn" aria-label="Dismiss these words" onClick={() => {
        const back = letGo(o);
        offerUndo('Words dismissed', async () => back());
      }}>
        <Icon name="close" size={14} />
      </button>
    </div>
  ));
});

/** Messages that couldn't go and don't stand in the conversation. One that's in the box, as it is, is sent from there: under its own id all the same. */
export function Unsent({ failed, whole, busy, onSend, onEdit, onDrop }: { failed: Words[]; /** What the box would send. */ whole: string | null; busy: boolean; onSend: (w: Words) => void; onEdit: (w: Words) => void; onDrop: (w: Words) => void }) {
  return failed.map((f) => {
    const here = f.boxed && whole === f.text;
    return (
      <div key={f.id} className="failed-draft" role="status">
        <span className="hint" title={f.maybe && !f.named ? 'Check the conversation before sending it again.' : undefined}>{f.maybe ? 'May have been sent' : f.asked ? 'Not sent: it asked something since' : 'Not sent'}</span>
        {here ? <span>In the box</span> : <bdi>{uploadSummary(f.text)}</bdi>}
        {!here && <button type="button" className="btn" aria-label="Send this unsent message" disabled={busy} onClick={() => onSend(f)}>Send</button>}
        {!here && <button type="button" className="btn" onClick={() => onEdit(f)}>Edit</button>}
        {copyable(f.refusal) && <CopyDetailsButton className="btn" failure={{ where: 'message', at: f.refusal!.at, status: f.refusal!.status, code: f.refusal!.code }} />}
        <button type="button" className="icon-btn" aria-label="Delete unsent message" onClick={() => onDrop(f)}><Icon name="close" size={14} /></button>
      </div>
    );
  });
}
