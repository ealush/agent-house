import { useRef, useState } from 'react';
import { age } from './agents.ts';
import type { HostApi, NoticesState } from './api.ts';
import { Coded } from './Coded.tsx';
import { errorText } from './errors.ts';
import { Icon } from './icons.tsx';
import { SENDER_UNKNOWN } from './senderUnknown.ts';
import { useStill } from './still.ts';

/** What agents want you to know (server/notices): there until you dismiss it, on every device. */
export function Notices({ notices, client, first, onOpen }: { notices: NoticesState; client: HostApi; first: boolean; /** To the session a notice is from, when it's there to open. */ onOpen: (uid: string) => (() => void) | undefined }) {
  const box = useRef<HTMLElement>(null);
  useStill(box);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { count } = notices;
  // What's worth your attention first, each newest first.
  const open = [...notices.open].sort((a, b) => Number(b.level === 'attention') - Number(a.level === 'attention'));
  const dismiss = async (ids: string[]) => {
    setBusy(true);
    setError(null);
    try {
      await client.dismissNotices(ids);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section ref={box} aria-label="Notices">
      <h2 className={`section-label ${first ? 'first' : ''}`} data-flip="h:notices">
        Notices <span className="count">{count}</span>
        {open.length > 1 && (
          <button className="linkish notices-clear" disabled={busy} onClick={() => void dismiss(open.map((n) => n.id))}>
            {count > open.length ? `Dismiss these ${open.length}` : 'Dismiss all'}
          </button>
        )}
      </h2>
      {error && <p className="form-error" role="alert">{error}</p>}
      <ul className="notices">
        {open.map((n) => {
          const go = n.from && onOpen(n.from.uid);
          const who = n.from?.title || (n.from ? 'An agent' : n.unknown ? SENDER_UNKNOWN : '');
          return (
            <li key={n.id} className={`notice ${n.level}`} data-flip={`notice:${n.id}`}>
              <Icon name={n.level === 'attention' ? 'flag' : 'bell'} size={14} />
              <div className="notice-body">
                <p dir="auto"><Coded text={n.text} links /></p>
                <span className="notice-from">
                  {n.level === 'attention' && <b>Needs attention · </b>}
                  {who && (go ? <button className="linkish" data-harmless onClick={go}><bdi>{who}</bdi></button> : <bdi>{who}</bdi>)}
                  {who && ' · '}
                  {age(n.at)}
                </span>
              </div>
              <button className="icon-btn" data-harmless aria-label={`Dismiss: ${n.text.slice(0, 60)}`} title="Dismiss" disabled={busy} onClick={() => void dismiss([n.id])}>
                <Icon name="close" size={14} />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
