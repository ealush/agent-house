import { useContext, useEffect, useId, useRef, useState } from 'react';
import { ConfirmButton } from './ConfirmButton.tsx';
import { request, type HostApi, type SendResult, type Subscription, type Win } from './api.ts';
import { SubscriptionPicker } from './SubscriptionPicker.tsx';
import { look } from './agents.ts';
import { readHandoff } from './gui/reducer.ts';
import { SheetBar } from './sheet.tsx';
import { useAhDialog } from './dialog.tsx';
import { errorText, isNetworkError } from './errors.ts';
import { HostFeaturesContext } from './ModelPicker.tsx';
import { sendId } from './outbox.ts';
import { aimed, begins, couldnt, fellBack, firstPick, fromLine, nextPick, NO_SUMMARY, withSummary } from './sendTo.ts';
import { useWordsVersion } from './useKeptWords.ts';
import { dropWords, keepWords, wordsOf } from './words.ts';

const STATUS = { waiting: 'Needs you', busy: 'Working', attention: 'Done', idle: 'Idle' } as const;
/** Where a page keeps what it used last for a host that doesn't (`summaryUsed`). */
const usedKey = (base: string) => `ah.summaryUsed:${base}`;
function usedHere(base: string): string[] {
  try {
    const kept = JSON.parse(localStorage.getItem(usedKey(base)) ?? '[]') as unknown;
    return Array.isArray(kept) ? kept.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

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
 * Send a handoff into another live session: which session it's from, a subscription summary of
 * it, then its latest assistant reply. The text is editable, and what you change in it stays. Delivery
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
  const [name] = useState(source.title);
  /** The first line put in, a link where that session is known, its name elsewhere; null once you took it out. */
  const lines = { link: fromLine(name, source.uid), name: fromLine(name, null) };
  const lineIn = (words: string) => Object.values(lines).find((l) => begins(words, l)) ?? null;
  const line = useRef<string | null>(left ? lineIn(left) : '');
  const [text, setText] = useState(left ?? '');
  const words = useRef(text);
  const edited = useRef(!!left);
  const write = (next: string) => {
    words.current = next;
    setText(next);
    if (edited.current) keep(next);
  };
  /** The summary in the message now. */
  const summaryIn = useRef('');
  // Found only after the dialog opened: a page that crashed lets go of its words a moment later.
  const beside = useWordsVersion();
  useEffect(() => {
    const late = edited.current ? undefined : wordsOf('handoff', client.base, source.uid)?.text;
    if (late) (edited.current = true), (line.current = lineIn(late)), (summaryIn.current = ''), (words.current = late), setText(late);
  }, [beside]);
  const keep = (words: string) => void (words.trim() ? void keepWords({ kind: 'handoff', base: client.base, uid: source.uid, text: words, on: source.runsOn?.id }) : dropWords('handoff', client.base, source.uid));
  const letGo = () => dropWords('handoff', client.base, source.uid);
  /** The last try, its answer lost or refused: pressed again as it was, it's that same message to the host. */
  const tried = useRef<{ id: string; uid: string; text: string } | null>(null);
  const features = useContext(HostFeaturesContext);
  const [hadReply, setHadReply] = useState(false);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState('Reading the session…');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  /** What you should know of the summary, short of a failure: whose it is instead, or that yours stayed. */
  const [note, setNote] = useState<string | null>(null);
  const [noSub, setNoSub] = useState(false);
  const [subs, setSubs] = useState<Subscription[]>([]);
  const [subId, setSubId] = useState<string | undefined>(undefined);
  const hostKeeps = (features(source.host)?.summaryUsed ?? 0) > 0;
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
  // A shell would run it; another machine's ah doesn't know the session, so it's no link there.
  const wanted = gone ? undefined : target && !target.agent ? '' : creatingNew || target?.host === source.host ? lines.link : lines.name;
  useEffect(() => {
    const was = line.current;
    if (wanted === undefined || was === null || was === wanted) return;
    if (was && !begins(words.current, was)) return void (line.current = null);
    line.current = wanted;
    write(aimed(words.current, was, wanted));
  }, [wanted]);

  useEffect(() => dialog.current?.showModal(), []);

  /** Another summary into the message, or none ('' as `summary`): what you wrote yourself stays. */
  function put(summary: string) {
    const next = withSummary(words.current, line.current ?? '', summaryIn.current, summary, latestRef.current);
    if (next === null) return;
    summaryIn.current = summary;
    write(next);
  }

  /** It's what the next Send to… starts with. A host that keeps this knows of every summary it wrote. */
  function used(id: string) {
    if (!hostKeeps) {
      try {
        localStorage.setItem(usedKey(client.base), JSON.stringify([id, ...usedHere(client.base).filter((u) => u !== id)]));
      } catch {}
    } else if (id === NO_SUMMARY) request('PUT', `${client.base}/api/summarize/used`, { id }).catch(() => {});
  }

  /**
   * The summary by `pick`, into the message. `before`: what was used, when `pick` is the one it opened with: if that one
   * fails, the next of them is asked, once, and it says so. One you picked yourself says why, and the reply stands there.
   */
  async function draft(pick: string, listed: Subscription[], before?: string[]) {
    const mine = ++gen.current;
    const ask = async (id: string) => (await client.summarize(`Session: ${source.title}\n\n${transcriptRef.current}`, id)).summary;
    const nameOf = (id: string) => listed.find((s) => s.id === id)?.name ?? 'It';
    let summary = '';
    let failed: string | null = null;
    let instead: string | null = null;
    let by = pick;
    setSummaryError(null);
    setNote(null);
    if (pick !== NO_SUMMARY && transcriptRef.current.trim()) {
      setStatus('Summarizing the session…');
      try {
        summary = await ask(pick);
      } catch (e) {
        const why = errorText(e);
        // The host itself out of reach is no model's fault, and no other would do better.
        const away = isNetworkError(e);
        failed = away ? why : couldnt(nameOf(pick), why);
        const next = !away && before && nextPick(listed, before, pick);
        if (next && mine === gen.current) {
          setStatus(`${failed} Asking ${next.name}…`);
          try {
            summary = await ask(next.id);
            [by, failed, instead] = [next.id, null, fellBack(nameOf(pick), why, next.name)];
          } catch (again) {
            failed += ` ${couldnt(next.name, errorText(again))}`;
          }
        }
      }
      if (mine !== gen.current) return;
    }
    if (!failed && (summary || (pick === NO_SUMMARY && !before))) used(by);
    setSubId(by);
    setSummaryError(failed);
    if (instead) setNote(instead);
    // Words of yours that came back meanwhile are the message.
    if (!before || !edited.current) put(summary);
  }

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const [handoff, listed, before] = await Promise.all([
          readHandoff((before, limit) => client.feedPage(source.uid, before, limit)),
          client.subscriptions().catch(() => [] as Subscription[]),
          hostKeeps ? request<{ used: string[] }>('GET', `${client.base}/api/summarize/used`).then((r) => r.used, () => [] as string[]) : usedHere(client.base),
        ]);
        if (!live) return;
        transcriptRef.current = handoff.transcript;
        latestRef.current = handoff.latest;
        setHadReply(!!handoff.latest.trim());
        setSubs(listed);
        const pick = firstPick(listed, before);
        setSubId(pick || undefined);
        setNoSub(!pick);
        // What you wrote in it before stands: no summary is asked for that.
        if (edited.current) return;
        if (pick) await draft(pick, listed, before);
        else put('');
      } catch (e) {
        if (live && !/no transcript/i.test((e as Error).message)) setLoadError((e as Error).message);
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
        <p className="hint">Which session it’s from, a summary of it, then its latest reply. Edit it, then send it on. A busy session queues it until the agent is free. New session starts another one with this as its first message.</p>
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
        {note && <p className="hint" role="status">{note}</p>}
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
              none={{ id: NO_SUMMARY, name: 'No summary' }}
              onPick={(id) => {
                // Nothing is asked for that couldn't go in.
                if (withSummary(words.current, line.current ?? '', summaryIn.current, '', latestRef.current) === null) return setNote('You changed the summary in the message, so it stays.');
                setSubId(id);
                setLoading(true);
                void draft(id, subs).finally(() => setLoading(false));
              }}
            />
          </div>
        )}
        {loading ? (
          <p className="hint">{status}</p>
        ) : (
          <label className="field">
            <span>Message</span>
            <textarea ref={box} value={text} onChange={(e) => ((edited.current = true), write(e.target.value))} rows={10} placeholder="Write what to send." />
          </label>
        )}
        {!loading && !loadError && !hadReply && text.trim() === (line.current ?? '') && <p className="hint">This session has no assistant reply yet. Write what to send.</p>}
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
