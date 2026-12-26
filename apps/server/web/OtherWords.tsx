import { memo } from 'react';
import { offerUndo } from './ask.tsx';
import { clock, stamp } from './dates.ts';
import { Icon } from './icons.tsx';
import { SENDER_UNKNOWN } from './senderUnknown.ts';
import { toast } from './toast.tsx';
import { uploadSummary } from './uploads.ts';
import { letGo, type Words } from './words.ts';

/** Words that aren't in the box because others are (words.ts): a line each over it, to use or let go (with an Undo). Not drawn again as you type. */
export const OtherWords = memo(function OtherWords({ others, onUse, started }: { others: Words[]; onUse: (w: Words) => void; /** A New session's, that Start was pressed for. */ started?: (w: Words) => boolean }) {
  return others.map((o) => (
    <div key={`${o.at} ${o.text}`} className="failed-draft other-words" role="status">
      <span className="hint">{`${o.unknown ? SENDER_UNKNOWN : started?.(o) ? 'Was being started' : `From ${o.from ?? 'this device'}`}, ${Date.now() - o.at < 12 * 3600_000 ? clock(o.at) : stamp(o.at)}`}</span>
      <bdi>{uploadSummary(o.text)}</bdi>
      <button type="button" className="btn" onClick={() => onUse(o)}>
        Use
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

/** Words back without the files that were still uploading when their page went: said which, and no chip left naming nothing. */
export function withoutLost(text: string, lost?: string[]): string {
  if (!lost?.length) return text;
  // Not in the middle of drawing the box that asks.
  queueMicrotask(() => toast({ text: `${lost.length === 1 ? `${lost[0]} wasn't` : `${lost.join(', ')} weren't`} uploaded. Attach ${lost.length === 1 ? 'it' : 'them'} again.`, tone: 'error' }));
  return lost.reduce((t, name) => t.replace(`@${name} `, '').replace(`@${name}`, ''), text);
}
