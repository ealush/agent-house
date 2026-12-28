import { Suspense, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ApiError, type HistoryItem, type HostApi, type Win } from './api.ts';
import { age, look, shortModel } from './agents.ts';
import { AgentLogo } from './logos.tsx';
import { Icon } from './icons.tsx';
import { ConfirmButton } from './ConfirmButton.tsx';
import { offerUndo, showError } from './ask.tsx';
import { surfaceFor } from './surface.ts';
import { cameWith } from './askGuard.ts';
import { offerFocus, useDraftSync } from './useDraftSync.ts';
import { interruptedLine, wasWord } from './InterruptedCard.tsx';
import { useReviewFor } from './reviewContext.ts';
import { machineNote } from './machines.ts';
import { useClientOf } from './useMachine.ts';
import { HostFeaturesContext } from './ModelPicker.tsx';
import { boxOf, leaveBox, uploadingIn } from './Composer.tsx';
import { withoutLost } from './attachments.tsx';
import { asWas, dropFailed, endWas, failedSends, failSend, giveWas, sendId, setBoxed, takeWas, withdraw } from './outbox.ts';
import { bringsBack, useOver, type Rest } from './over.ts';
import type { Kept } from './gui/NotSent.tsx';
import { SessionMark } from './SessionMark.tsx';
import { useRoom } from './useRoom.ts';
import { dropWords, keepOther, keepWords, onWords, wordsOf, wordsVersion, type Words } from './words.ts';

type Props = {
  item: HistoryItem;
  client: HostApi;
  /** The harness's transcript adapter: the conversation stays readable in the GUI. */
  feed: string | null;
  narrow: boolean;
  /** Resume the session; it comes back under the same key, so the view turns live in place. */
  onResume: () => Promise<void>;
  /** Back on a phone, Close in a pane. */
  onClose: () => void;
  closeLabel?: string;
};

/** A stand-in window for reading an ended conversation in the GUI surface. */
function readOnlyWin(item: HistoryItem, feed: string): Win {
  return {
    id: '', host: item.host, runsOn: item.runsOn, key: '', session: '', index: 0, name: item.title, title: item.title, uid: item.ref,
    agent: item.harness, harnessId: item.harnessId, model: item.model, statusSource: 'activity', command: item.harness,
    cwd: item.cwd, project: item.project, projectPath: item.cwd, branch: null, worktree: !!item.worktree,
    status: 'idle', detail: null, ask: null, answerable: false, viewers: 0, devices: [], activity: item.at, createdAt: item.at,
    panes: 1, pinned: item.pinned, queued: 0, unsent: 0, delivering: null, order: null, launch: null, launchModel: null, launchEffort: null, launchMode: null,
    feed, fork: null,
  };
}

/**
 * A session that ended, shown where it was: the same header, the conversation
 * (when the agent has a transcript adapter), and one bar to pick it back up.
 * Typing a message resumes the session and delivers it. One that's on its way to another machine
 * hasn't ended: it says where to, and there's nothing to pick up until it's there, or the move failed.
 */
export function EndedSession({ item, client: hub, feed, narrow, onResume, onClose, closeLabel = 'Close' }: Props) {
  const [text, setText] = useState(() => boxOf(item.ref));
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const room = useRoom(body, item.project, narrow);
  const client = useClientOf(hub, item);
  // A message that couldn't go stands in the empty box. It stays kept as that message until the host has it or you
  // change it: this page may be gone in a moment (a session that moved, or was relaunched), and it's no draft besides.
  const beside = useSyncExternalStore(onWords, wordsVersion);
  const failed = useMemo(() => failedSends(hub.base, item.ref), [beside, hub, item.ref]);
  const [shown, setShown] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const unsent = failed.find((f) => f.id === shown && f.text === text);
  const draft = unsent || sending ? '' : text;
  const draftSync = useDraftSync(hub, item.ref, draft, (t, _parts, lost) => setText(withoutLost(t, lost)), undefined, box, uploadingIn(item.ref), item.runsOn?.id);
  useEffect(() => leaveBox(item.ref, draft), [item.ref, draft]);
  const agent = item.harness === 'shell' ? null : item.harness;
  const name = look(agent).name;
  const Surface = feed ? surfaceFor('gui') : null;
  const win = feed ? readOnlyWin(item, feed) : null;
  const review = useReviewFor(item.host, item.ref, null, item.project);

  useEffect(() => {
    if (!narrow) offerFocus(box.current, { preventScroll: true });
  }, [item.ref]);

  useEffect(() => {
    const next = failed.find((f) => !cleared.current.has(f.id));
    if (text.trim() || sending || !next) return;
    setShown(next.id);
    setText(next.text);
  }, [failed, sending]);
  /** Those you emptied out of the box, or wrote over: they stand in the conversation, and don't come back in by themselves. */
  const cleared = useRef(new Set<string>());
  const writtenOver = useOver(box);
  /** The message you've just changed: let go once what it became is kept as the draft (`useDraftSync`, above); what the draft was, from then on. */
  const changed = useRef<Words | null>(null);
  useEffect(() => {
    const was = changed.current;
    changed.current = null;
    if (!was || wordsOf('draft', hub.base, item.ref)?.text !== text) return;
    dropFailed(was);
    giveWas(hub.base, item.ref, [was]);
  }, [text]);
  const rest = useRef<Rest>({});
  function type(next: string, how?: string) {
    const over = writtenOver();
    for (const f of failed) setBoxed(f, false);
    if (bringsBack(rest.current, how, text, next)) giveWas(hub.base, item.ref, rest.current.were);
    else if (over || !next.trim()) {
      if (unsent) dropFailed(unsent), giveWas(hub.base, item.ref, [unsent]);
      rest.current = { were: endWas(hub.base, item.ref), text };
      for (const w of rest.current.were!) cleared.current.add(w.id);
      if (!next) draftSync.saveNow('');
    } else if (unsent) changed.current = unsent;
    setText(next);
  }
  /** One that stands in the conversation (gui/NotSent.tsx), by its buttons: in the box from here, or away. */
  function kept({ id, act }: Kept) {
    const f = failed.find((f) => f.id === id);
    if (!f || busy) return;
    if (act === 'drop') {
      dropFailed(f);
      if (f === unsent) setText('');
      return offerUndo('Unsent message deleted', async () => void (cleared.current.add(f.id), keepWords(f)));
    }
    // What the box held stays, beside it once the session is back.
    if (draft.trim()) keepOther({ kind: 'draft', base: hub.base, uid: item.ref, text: draft, was: takeWas(hub.base, item.ref) });
    cleared.current.delete(f.id);
    setShown(f.id);
    setText(f.text);
    if (act === 'again') void go(f);
    else box.current?.focus();
  }
  const onKept = useRef(kept);
  onKept.current = kept;
  useEffect(() => {
    const hear = (e: Event) => {
      const d = (e as CustomEvent<Kept>).detail;
      if (d.uid === item.ref) onKept.current(d);
    };
    window.addEventListener('ah:kept', hear);
    return () => window.removeEventListener('ah:kept', hear);
  }, [item.ref]);
  // A new session's first message that couldn't go, its session ended by then.
  const inBox = useRef('');
  inBox.current = draft;
  useEffect(() => {
    const onUnsent = (e: Event) => {
      const d = (e as CustomEvent<{ uid: string; text: string }>).detail;
      if (d.uid !== item.ref) return;
      e.preventDefault();
      if (inBox.current.trim()) keepOther({ kind: 'draft', base: hub.base, uid: item.ref, text: d.text });
      else setText(d.text);
    };
    window.addEventListener('ah:unsent', onUnsent);
    return () => window.removeEventListener('ah:unsent', onUnsent);
  }, [hub, item.ref]);
  const named = (useContext(HostFeaturesContext)(item.host)?.sendId ?? 0) > 0;
  /** The message, on this device until the host has it; its draft let go with it. Refused, it stands as not sent. */
  async function deliver(msg: string, first?: () => Promise<void>, again?: Words) {
    // Under the id it had, if it's one that couldn't go: the one shown, or put in the box, not another that says the same.
    const { it, was } = asWas(hub.base, item.ref, msg, again ?? unsent ?? failed.find((f) => f.boxed && f.text.trim() === msg));
    const id = it?.id ?? sendId();
    const on = item.runsOn?.id;
    keepWords({ kind: 'send', base: hub.base, uid: item.ref, id, text: msg, named, was, ...(on ? { on } : {}) });
    setSending(true);
    draftSync.saveNow('');
    try {
      await first?.();
      await withdraw(client, item.ref, was);
      await client.send(item.ref, msg, true, named ? id : undefined);
      dropWords('send', hub.base, item.ref, id);
      setText('');
    } catch (e) {
      failSend(hub.base, item.ref, { id, text: msg, named, maybe: !(e instanceof ApiError), on });
      setShown(id);
      setText(msg);
      throw e;
    } finally {
      setSending(false);
    }
  }

  async function go(again?: Words) {
    if (busy || to) return;
    setBusy(true);
    try {
      const msg = (again?.text ?? text).trim();
      if (item.interrupted) {
        // Restored first (server/interruptions): told where it stopped, then your message after.
        await (msg ? deliver(msg, onResume, again) : onResume());
        return;
      }
      if (msg) {
        // The send path resumes a dead session first, then delivers.
        await deliver(msg, undefined, again);
      }
      await onResume();
    } catch (e) {
      showError(e, cut ? "Couldn't restore" : "Couldn't resume");
    } finally {
      setBusy(false);
    }
  }

  // What waits in it, and why it stays ended with automatic recovery on: asked once, it can't change while it's ended.
  const [left, setLeft] = useState({ waiting: 0, stays: false });
  useEffect(() => {
    if (item.kind !== 'ended' || item.moved || item.moving) return;
    let gone = false;
    void Promise.all([client.queue(item.ref).catch(() => []), client.recovery(item.ref).catch(() => null)]).then(([q, r]) => {
      if (!gone) setLeft({ waiting: q.length, stays: !!r?.leftEnded && r.auto && !!r.recovery && r.recovery.state !== 'resolved' });
    });
    return () => void (gone = true);
  }, [hub, item.runsOn?.id, item.ref, item.at]);

  const to = item.moving?.to ?? null;
  const cut = to ? null : (item.interrupted ?? null);
  const endedWord = to ? `Moving to ${to}…` : `${cut ? 'Interrupted' : 'Ended'} ${age(item.at) === 'now' ? 'just now' : `· ${age(item.at)}`}`;
  const pill = cut ? 'pill ended interrupted' : 'pill ended';
  const verb = cut ? 'Restore' : 'Resume';
  const reviewPill = review?.link ? (
    <button
      type="button"
      className={`pill review-pill ${review.link.readyToMerge ? 'attention' : review.link.needsYou > 0 ? 'waiting' : ''}`}
      onClick={() => review.open(review.link!.stackId, review.link!.pr)}
      title={`Open "${review.link.stackTitle}" in Review`}
    >
      <Icon name="stack" size={13} />
      {review.link.role || (review.link.pr ? `#${review.link.pr}` : 'Review')}
    </button>
  ) : null;

  return (
    // A screen for ⌘↵ (confirm.ts): Resume answers it from anywhere in the view.
    <div className="ended-session" data-confirm={to ? undefined : ''}>
      <header className="session-head">
        {narrow ? (
          <button className="icon-btn" onClick={onClose} aria-label="Back" data-back>
            <Icon name="back" size={24} />
          </button>
        ) : null}
        {!narrow && <SessionMark w={{ agent, status: 'idle' }} />}
        {/* As a live session's header: the title and how it stands, then where it worked. */}
        <div className="session-title">
          <div className="session-line">
            <span className="name static">{item.title}</span>
            <span className={pill} title={cut ? `${interruptedLine(cut)}; it ${wasWord(cut)}` : undefined}>
              {endedWord}
            </span>
          </div>
          <span className="session-where">
            {narrow && <SessionMark w={{ agent, status: 'idle' }} />}
            <span className="session-location">{[item.project ?? (agent ? null : item.cwd), agent ? name : 'Shell', shortModel(item.model), machineNote(item, false)].filter(Boolean).join(' · ')}</span>
          </span>
        </div>
        {reviewPill}
        {!narrow && (
          <button className="btn ghost small" onClick={onClose}>
            {closeLabel}
          </button>
        )}
      </header>
      <div className="session-body" id={room} ref={body}>
        <div className="session-main">
          {Surface && win ? (
            <Suspense fallback={<div className="surface" />}>
              <Surface w={win} client={client} hidden={false} showKeys={false} onAnswer={() => {}} onReply={() => box.current?.focus()} onUseTerminal={() => void go()} refresh={() => {}} />
            </Suspense>
          ) : (
            <div className="ended-empty">
              <span className="chip xl" style={{ '--agent': look(agent).color } as React.CSSProperties}>
                <AgentLogo id={agent} size={28} />
              </span>
              {to ? <p>Moving to {to}…</p> : <><p>
                <strong>{item.title}</strong> {cut ? 'was interrupted' : 'ended'} {age(item.at) === 'now' ? 'just now' : `${age(item.at)} ago`}.
              </p>
              <p className="hint">{verb} starts {agent ? `${name} on the same conversation` : 'a shell'} in {item.cwd}{item.runsOn ? ` on ${item.runsOn.name}` : ''}.</p></>}
            </div>
          )}
          {cut && (
            <p className="interrupted-note" role="status">
              {interruptedLine(cut)}, and it {wasWord(cut)}. {cut.midTurn ? `${verb} brings it back in the same conversation and tells it where it stopped, before your message.` : `${verb} brings it back in the same conversation.`}
            </p>
          )}
          {!to && (left.waiting > 0 || left.stays) && (
            <p className="interrupted-note" role="status">
              {[
                left.stays && 'Keep going is on, but this session was ended on purpose, so it stays ended.',
                left.waiting > 0 && (left.waiting === 1 ? `A message still waits in it, and goes in after you ${verb.toLowerCase()}.` : `${left.waiting} messages still wait in it, and go in after you ${verb.toLowerCase()}.`),
              ].filter(Boolean).join(' ')}
            </p>
          )}
          {/* What was typed is kept for when the box is back. */}
          {to ? (
            <p className="on-its-way" role="status">Moving to {to}… This can take a minute.</p>
          ) : <form
            className="composer ended-bar"
            onSubmit={(e) => {
              e.preventDefault();
              void go();
            }}
          >
            <textarea
              data-unsent="kept"
              ref={box}
              rows={1}
              value={text}
              disabled={busy}
              placeholder={agent ? 'Message to resume' : 'Resume the shell'}
              aria-label="Message to send when the session resumes"
              onChange={(e) => type(e.target.value, (e.nativeEvent as InputEvent).inputType)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (cameWith(e.currentTarget)) return;
                  void go();
                }
              }}
            />
            <ConfirmButton type="submit" className="btn primary" disabled={busy}>
              {busy ? (cut ? 'Restoring…' : 'Resuming…') : text.trim() ? `${verb} and send` : verb}
            </ConfirmButton>
          </form>}
        </div>
      </div>
    </div>
  );
}
