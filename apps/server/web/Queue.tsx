import { useEffect, useRef, useState } from 'react';
import type { HostApi, QueueItem } from './api.ts';
import { shortcutTitle } from './shortcuts.tsx';
import { errorText } from './errors.ts';
import { offerResume } from './ask.tsx';
import { removeQueued } from './queueActs.ts';
import { every } from './poll.ts';
import { Loading } from './loadingStates.tsx';

/** This conversation's queue, as a side panel: review, send now, or cancel follow-ups. */
export function QueuePanel({ client, uid, undoes, canResume, onChange, onShowTerminal }: {
  /** `undoes`: the host puts a removed message back (`features.undoDelete` 2). `canResume`: the host starts an exited agent again on Resume (its `resumeInPlace`). `onShowTerminal`: its terminal, for a prompt no card shows. */
  client: HostApi; uid: string; undoes: boolean; canResume?: boolean; onChange: () => void; onShowTerminal?: () => void;
}) {
  const [items, setItems] = useState<QueueItem[] | null>(null);
  // The words and the code together, so "Show terminal" can't outlive the failure it belongs to.
  const [error, setError] = useState<{ text: string; code?: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const version = useRef(0);

  useEffect(() => {
    let stopped = false;
    const load = async () => {
      const current = ++version.current;
      try {
        const next = await client.queue(uid);
        if (!stopped && current === version.current) { setItems(next); setError(null); }
      } catch (e) {
        if (!stopped && current === version.current) setError({ text: errorText(e), code: (e as { code?: string | null })?.code });
      }
    };
    load();
    const stop = every(1500, load);
    return () => { stopped = true; stop(); };
  }, [client, uid]);

  async function refresh() {
    ++version.current;
    try {
      const next = await client.queue(uid);
      ++version.current;
      setItems(next);
      setError(null);
      onChange();
    } catch (e) {
      setError({ text: errorText(e), code: (e as { code?: string | null })?.code });
    }
  }

  async function remove(id?: string) {
    if (busy) return;
    setBusy(true);
    try {
      if (id) await removeQueued(client, undoes, uid, id, refresh);
      else await client.clearQueue(uid);
      await refresh();
    } catch (e) {
      setError({ text: errorText(e), code: (e as { code?: string | null })?.code });
    } finally { setBusy(false); }
  }

  /** Urgent follow-up: stop the live turn and deliver this message right away. */
  async function sendNow(item: QueueItem) {
    if (busy) return;
    setBusy(true);
    try {
      await client.sendNow(uid, item.id);
      await refresh();
    } catch (e) {
      if (!(canResume && (await offerResume(e, () => client.resume(uid).finally(refresh))))) setError({ text: errorText(e), code: (e as { code?: string | null })?.code });
    } finally { setBusy(false); }
  }

  return (
    <div className="queue-panel">
      <p className="hint">Queued for this conversation, sent in order when the agent is free. Messages already sent cannot be cancelled.</p>
      {error && <p role="alert">{error.text}{error.code === 'answer_in_terminal' && onShowTerminal && <> <button className="btn ghost small" onClick={onShowTerminal}>Show terminal</button></>}</p>}
      {items === null && !error && <Loading />}
      {items?.length === 0 && <p className="hint">No queued messages.</p>}
      <ol className="queue-items" data-rove>
        {items?.map((item) => (
          <QueueRow key={item.id} item={item} first={item === items[0]} busy={busy} onSendNow={() => sendNow(item)} onCancel={() => remove(item.id)} />
        ))}
      </ol>
      {!!items?.length && <button className="btn ghost small danger queue-clear-all" disabled={busy} onClick={() => remove()}>Cancel all queued</button>}
    </div>
  );
}

/** One queued follow-up: collapsed to its first line until expanded. */
function QueueRow({ item, first, busy, onSendNow, onCancel }: {
  item: QueueItem; first: boolean; busy: boolean; onSendNow: () => void; onCancel: () => void;
}) {
  const [open, setOpen] = useState(false);
  const firstLine = item.text.split('\n')[0];
  const collapsible = item.text.length > 160 || firstLine.length < item.text.length;
  const preview = firstLine.length > 160 ? `${firstLine.slice(0, 160)}…` : firstLine;
  return (
    <li>
      {open || !collapsible ? <pre>{item.text}</pre> : <pre className="queue-preview">{preview}</pre>}
      {collapsible && (
        <button className="btn ghost small queue-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? 'Collapse' : 'Expand'}
        </button>
      )}
      <div className="queue-actions">
        <button className="btn primary small" disabled={busy} onClick={onSendNow} title={first ? shortcutTitle('Stop the current turn and deliver this message now', 'send-now') : 'Stop the current turn and deliver this message now'}>
          Send now
        </button>
        <button className="btn small" disabled={busy} onClick={onCancel}>Cancel message</button>
      </div>
    </li>
  );
}
