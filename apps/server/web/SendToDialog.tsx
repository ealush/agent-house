import { useContext, useEffect, useId, useRef, useState } from 'react';
import { ConfirmButton } from './ConfirmButton.tsx';
import type { HostApi, SendResult, Subscription, Win } from './api.ts';
import { SubscriptionPicker } from './SubscriptionPicker.tsx';
import { look } from './agents.ts';
import { handoffText, readHandoff } from './gui/reducer.ts';
import { SheetBar } from './sheet.tsx';
import { useAhDialog } from './dialog.tsx';
import { errorText } from './errors.ts';
import { HostFeaturesContext } from './ModelPicker.tsx';
import { sendId } from './outbox.ts';
import { useWordsVersion } from './useKeptWords.ts';
import { dropWords, keepWords, wordsOf } from './words.ts';

const STATUS = { waiting: 'Needs you', busy: 'Working', attention: 'Done', idle: 'Idle' } as const;
/** Select value for starting a session instead of delivering into a live one. */
const NEW_SESSION = '\u0000new';

type Props = {
  client: HostApi;
  clientFor: (host: string | undefined) => HostApi;
  source: Win;
  /** Live sessions in sidebar order. The source is left out of the picker. */
  windows: Win[];
  multiHost: boolean;
  onClose: () => void;
  onSent: (r: SendResult) => void;
  /** Open the new-session dialog with this text as its first message. */
  onNewSession: (prompt: string) => void;
};

function optionLabel(w: Win): string {
  return `${w.title} · ${look(w.agent).name} · ${STATUS[w.status]}`;
}

/** Consecutive runs of the same project (or host, when more than one is online). */
function groupsOf(list: Win[], multiHost: boolean): { id: string; windows: Win[] }[] {
  const out: { id: string; windows: Win[] }[] = [];
  for (const w of list) {
    const id = (multiHost ? w.host : w.project) || 'Sessions';
    const last = out.at(-1);
    if (last && last.id === id) last.windows.push(w);
    else out.push({ id, windows: [w] });
  }
  return out;
}

/**
 * Send a handoff into another live session: a subscription summary of this
 * session, then its latest assistant reply. The text is editable. Delivery
 * is the normal queue: typed now when the target is idle, queued when it is busy.
 */
export function SendToDialog({ client, clientFor, source, windows, multiHost, onClose, onSent, onNewSession }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(dialog, () => (dropWords('handoff', client.base, source.uid), onClose()));
  const box = useRef<HTMLTextAreaElement>(null);
  const transcriptRef = useRef('');
  const latestRef = useRef('');
  const gen = useRef(0);
  const goneId = useId();
  // What you changed in it stays (words.ts), over a page that closed; the summary doesn't write over that.
  const [left] = useState(() => wordsOf('handoff', client.base, source.uid)?.text);
  const [text, setText] = useState(left ?? '');
  const edited = useRef(!!left);
  const write = (next: string) => void (edited.current || setText(next));
  // Found only after the dialog opened: a page that crashed lets go of its words a moment later.
  const beside = useWordsVersion();
  useEffect(() => {
    const late = edited.current ? undefined : wordsOf('handoff', client.base, source.uid)?.text;
    if (late) setText(((edited.current = true), late));
  }, [beside]);
  const keep = (words: string) => (words.trim() ? void keepWords({ kind: 'handoff', base: client.base, uid: source.uid, text: words, on: source.runsOn?.id }) : dropWords('handoff', client.base, source.uid));
  const letGo = () => dropWords('handoff', client.base, source.uid);
  /** The last try, its answer lost or refused: pressed again as it was, it's that same message to the host. */
  const tried = useRef<{ id: string; uid: string; text: string } | null>(null);
  const features = useContext(HostFeaturesContext);
  const [hadReply, setHadReply] = useState(false);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState('Reading the session…');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [noSub, setNoSub] = useState(false);
  const [subs, setSubs] = useState<Subscription[]>([]);
  const [subId, setSubId] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const others = windows.filter((w) => w.key !== source.key);
  // Until you pick one: another agent, in this project if there is one. Never a
  // shell, which would run a reply's lines as commands; with no agent, a new session.
  // Whose it is from the moment this opens: you write to that one, whatever the others do meanwhile.
  const [to, setTo] = useState<{ key: string; title: string; host: string }>(() => {
    const agents = others.filter((w) => w.agent);
    return agents.find((w) => w.host === source.host && w.project === source.project) ?? agents[0] ?? { key: NEW_SESSION, title: '', host: '' };
  });
  const creatingNew = to.key === NEW_SESSION;
  const target = creatingNew ? null : (others.find((w) => w.key === to.key) ?? null);
  // Its session ended: never another in its place. You choose again.
  const gone = !creatingNew && !target;
  const pick = (key: string) => {
    const w = others.find((o) => o.key === key);
    if (w || key === NEW_SESSION) setTo(w ?? { key: NEW_SESSION, title: '', host: '' });
  };
  const groups = groupsOf(others, multiHost);

  useEffect(() => dialog.current?.showModal(), []);

  async function draftFrom(subscriptionId: string | undefined, transcript: string, latest: string) {
    const mine = ++gen.current;
    let summary = '';
    if (subscriptionId && transcript.trim()) {
      setStatus('Summarizing the session…');
      const titled = `Session: ${source.title}\n\n${transcript}`;
      summary = (await client.summarize(titled, subscriptionId)).summary;
    }
    if (mine !== gen.current) return;
    const next = handoffText(summary, latest);
    write(next);
    setHadReply(!!next.trim());
    setSummaryError(null);
  }

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const [handoff, listed] = await Promise.all([
          readHandoff((before, limit) => client.feedPage(source.uid, before, limit)),
          client.subscriptions().catch(() => [] as Subscription[]),
        ]);
        if (!live) return;
        transcriptRef.current = handoff.transcript;
        latestRef.current = handoff.latest;
        setSubs(listed);
        const chosen = listed.find((s) => s.isDefault) ?? listed[0];
        setSubId(chosen?.id);
        setNoSub(!chosen);
        if (!chosen) {
          const next = handoffText('', handoff.latest);
          write(next);
          setHadReply(!!next.trim());
          return;
        }
        await draftFrom(chosen.id, handoff.transcript, handoff.latest);
      } catch (e) {
        if (!live) return;
        const msg = (e as Error).message;
        if (/no transcript/i.test(msg)) {
          write('');
          return;
        }
        // A summary failure still leaves the latest reply to send.
        if (latestRef.current || transcriptRef.current) {
          write(handoffText('', latestRef.current));
          setHadReply(!!latestRef.current.trim());
          setSummaryError(msg);
          return;
        }
        setLoadError(msg);
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => {
      live = false;
      gen.current++;
    };
    // The transcript is read once, when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.uid]);

  useEffect(() => {
    if (!loading) box.current?.focus();
  }, [loading]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body || (!creatingNew && !target)) return;
    if (creatingNew) {
      onNewSession(body);
      letGo();
      onClose();
      return;
    }
    if (!target) return;
    setBusy(true);
    setError(null);
    const to = clientFor(target.host);
    const named = (features(target.host)?.sendId ?? 0) > 0;
    const id = tried.current?.uid === target.uid && tried.current.text === body ? tried.current.id : sendId();
    // From here it's a message to that session: were the page to close, it's looked for there.
    keepWords({ kind: 'send', base: to.base, uid: target.uid, id, text: body, named, on: target.runsOn?.id });
    letGo();
    try {
      const sent = await to.send(target.uid, body, true, named ? id : undefined);
      dropWords('send', to.base, target.uid, id);
      onSent(sent);
      onClose();
    } catch (err) {
      tried.current = { id, uid: target.uid, text: body };
      keep(body);
      dropWords('send', to.base, target.uid, id);
      setError(errorText(err));
      setBusy(false);
    }
  }

  const options = (list: Win[]) =>
    list.map((w) => (
      <option key={w.key} value={w.key}>
        {optionLabel(w)}
      </option>
    ));

  return (
    <dialog ref={dialog} className="dialog wide send-to" {...dialogProps}>
      <SheetBar onClose={dismiss} />
      <form onSubmit={submit}>
        <header className="ns-head">
          <h2>Send to…</h2>
        </header>
        <p className="hint">A summary of this session, then its latest reply. Edit it, then send it on. A busy session queues it until the agent is free. New session starts another one with this as its first message.</p>
        {loadError && <p className="form-error" role="alert">{loadError}</p>}
        {noSub && (
          <p className="hint">
            No chat subscription yet, so there is no summary.{' '}
            <a href="#settings/subscriptions" onClick={onClose}>
              Add one under Settings → Subscriptions
            </a>{' '}
            to include one.
          </p>
        )}
        {summaryError && <p className="form-error" role="alert">{summaryError}</p>}
        {subs.length > 0 && (
          <div className="field">
            <span>Summary by</span>
            <SubscriptionPicker
              subs={subs}
              value={subId}
              up={false}
              title="Chat subscription"
              note="For this summary"
              disabled={busy || loading}
              onPick={(id) => {
                setSubId(id);
                setLoading(true);
                edited.current = false;
                setSummaryError(null);
                draftFrom(id, transcriptRef.current, latestRef.current)
                  .catch((err: Error) => {
                    write(handoffText('', latestRef.current));
                    setHadReply(!!latestRef.current.trim());
                    setSummaryError(err.message);
                  })
                  .finally(() => setLoading(false));
              }}
            />
          </div>
        )}
        {loading ? (
          <p className="hint">{status}</p>
        ) : (
          <label className="field">
            <span>Message</span>
            <textarea ref={box} value={text} onChange={(e) => (setText(e.target.value), (edited.current = true), keep(e.target.value))} rows={10} placeholder="Write what to send." />
          </label>
        )}
        {!loading && !loadError && !hadReply && !text.trim() && <p className="hint">This session has no assistant reply yet. Write what to send.</p>}
        <label className="field">
          <span>Session</span>
          <select aria-label="Session to send to" value={to.key} aria-invalid={gone || undefined} aria-describedby={gone ? goneId : undefined} onChange={(e) => pick(e.target.value)}>
            {gone && (
              <option value={to.key} disabled>
                {to.title}
              </option>
            )}
            <option value={NEW_SESSION}>New session…</option>
            {groups.length > 1
              ? groups.map((g) => (
                  <optgroup key={g.id} label={g.id}>
                    {options(g.windows)}
                  </optgroup>
                ))
              : options(others)}
          </select>
        </label>
        {gone && (
          <p id={goneId} className="form-error" role="alert">
            {/* A session on this one's host is gone only by ending; another host may just be out of reach. */}
            {`“${to.title}” ${to.host === source.host ? 'has ended' : `has ended, or ${to.host} can’t be reached`}. Choose where to send this.`}
          </p>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="btn ghost" onClick={dismiss}>
            Cancel
          </button>
          <ConfirmButton type="submit" className="btn primary" disabled={busy || loading || !text.trim() || (!creatingNew && !target)}>
            {busy ? 'Sending…' : creatingNew ? 'New session…' : 'Send'}
          </ConfirmButton>
        </div>
      </form>
    </dialog>
  );
}
