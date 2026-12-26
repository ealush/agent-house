import { withCaret } from '../withCaret.ts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { HostApi, Subscription } from '../api.ts';
import type { Attachment, Finding, Followup, Layer, ReviewApi, ThreadMsg } from '../reviewApi.ts';
import { askConfirm, showError, showNotice } from '../ask.tsx';
import { Icon } from '../icons.tsx';
import { Markdown } from '../Markdown.tsx';
import { webHref } from '../webHref.ts';
import { SubscriptionPicker } from '../SubscriptionPicker.tsx';
import { FindingRow } from './Findings.tsx';
import { ComposerMic, DictationFoot, DictationHeard, pasteFiles, useComposerMic } from '../composerCore.tsx';
import { SnippetChips } from '../SnippetChips.tsx';
import { addSnippet, combine, type Snippet } from '../snippets.ts';

/** A question as it was asked: its words, the layer it was about and what was attached. A retry sends exactly this. */
type Question = { text: string; pr: number | null; attached: Attachment[] };
type Row = ThreadMsg & { key: string; pending?: boolean; failed?: string; question?: Question; followups?: Followup[] };

function Thinking({ since }: { since: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
  return (
    <div className="sidechat-thinking" aria-live="polite">
      <span className="thinking-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      Reading the code{s > 2 ? ` · ${s}s` : '…'}
    </div>
  );
}

/** Over a question: the layer it was asked on, and what was attached to it. */
function AskedOn({ m, layers }: { m: ThreadMsg; layers: Layer[] }) {
  const l = m.pr === null ? null : layers.find((x) => x.pr === m.pr);
  return (
    <div className="asked-on">
      <span className="asked-where">{l ? `On ${l.role || `#${l.pr}`}` : m.pr === null ? 'On the stack' : `On #${m.pr}`}</span>
      {m.context.map((c) => (
        <span key={`${c.kind}:${c.kind === 'finding' ? c.id : `${c.pr}:${c.path}:${c.kind === 'lines' ? c.start : ''}`}`} className="ctx-chip small" title={c.kind === 'lines' ? `${c.path}:${c.start}–${c.end}` : c.kind === 'file' ? c.path : c.label}>
          <Icon name={c.kind === 'finding' ? 'flag' : c.kind === 'file' ? 'file' : 'diff'} size={12} />
          <span className="ellipsis">{c.label}</span>
        </span>
      ))}
    </div>
  );
}

const STARTERS_LAYER = ['Should I merge this?', 'What could break here?', 'Summarize what changed and the risks', 'What should I ask the agent to fix?'];
const STARTERS_STACK = ['Should I merge this stack?', 'What are the biggest risks across layers?', 'Walk me through how the layers fit together', 'What should I look at first?'];

/**
 * The stack's one conversation with the reviewer, beside whatever you're
 * looking at. The layer you're on rides along as a chip (take it off to ask
 * about the whole stack), with anything you attached: findings, diff lines,
 * files. It answers from the exact revisions; what it proposes lands as cards
 * you keep or dismiss, and anything worth doing goes to the agent through Send.
 */
export function Thread({
  client,
  api,
  stackId,
  pr,
  layers,
  attached,
  onDetach,
  focus,
  onHide,
  sheet = false,
  sessionLabel = null,
  onSend,
  onDecision,
  onChanged,
}: {
  client: HostApi;
  api: ReviewApi;
  stackId: string;
  /** The layer you're on; null on the stack's overview. */
  pr: number | null;
  layers: Layer[];
  /** What you brought to the conversation (a finding's Discuss, a diff line's Ask): sent with the next question. */
  attached: Attachment[];
  /** Take one off (by key), or all of them (null) once they've gone with a question. */
  onDetach: (key: string | null) => void;
  /** Bumped when something is attached: the field takes focus, with what you'd started writing (a diff line's note). */
  focus: { n: number; text: string };
  /** Fold the panel away (or, in a phone's sheet, put the sheet away). */
  onHide?: () => void;
  sheet?: boolean;
  /** Name of the linked session for clearer "Send to <Session>" action labels. */
  sessionLabel?: string | null;
  /** Open the send dialog with this text. */
  onSend: (text: string) => void;
  onDecision: (text: string) => void;
  onChanged: () => void;
}) {
  const [rows, setRows] = useState<Row[]>([]);
  const [cards, setCards] = useState<Finding[]>([]);
  /** What was said is read: until then the first questions aren't shown, to be swapped for it. */
  const [read, setRead] = useState(false);
  const [subs, setSubs] = useState<Subscription[] | null>(null);
  const [subId, setSubId] = useState<string | undefined>(undefined);
  const [draft, setDraft] = useState('');
  // The box's chips (a long paste) and its mic: the same box as a session's (CMP-05, the app's ComposerBox).
  const [snippets, setSnippets] = useState<Snippet[]>([]);
  // Heard by the review host's speech subscription when it has one (D10, the app's reviewer box): the
  // session box's dictation whole, its ✓ in an empty box asking what's said once it's written.
  const mic = useComposerMic(
    'reviewer',
    {
      text: draft,
      caret: () => areaRef.current?.selectionStart ?? draft.length,
      set: (t, at) => withCaret(areaRef, () => setDraft(t), at),
      empty: () => !draft.trim() && !snippets.length,
      send: () => void ask(draft, snippets),
    },
    { client },
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const gen = useRef(0);
  const sending = useRef(false);
  // Which messages came by an answer here, and when (a count): a list read before that hasn't got them.
  const clock = useRef(0);
  const answered = useRef(new Map<number, number>());
  // The layer you're on is the question's scope until you take its chip off; a new layer puts it back.
  const [scoped, setScoped] = useState(true);
  useEffect(() => setScoped(true), [pr]);
  useEffect(() => {
    if (!focus.n) return;
    if (focus.text) setDraft((d) => (d.trim() ? `${d.trimEnd()}\n${focus.text}` : focus.text));
    areaRef.current?.focus({ preventScroll: true });
    areaRef.current?.scrollIntoView({ block: 'nearest' });
  }, [focus.n]);

  const load = () => {
    // One for the stack you left, or read before Clear, is not this conversation any more.
    const mine = gen.current;
    const since = clock.current;
    return api
      .thread(stackId)
      .then((t) => {
        if (mine !== gen.current) return;
        // What you asked while this was read isn't in it: it stays, below, with its Retry if it failed,
        // and with its answer and findings if they came first. Anything else it lacks is gone.
        const has = new Set(t.messages.map((m) => m.id));
        const came = (id: number | null | undefined) => id != null && (answered.current.get(id) ?? 0) > since;
        setRows((r) => [...t.messages.map((m) => ({ ...m, key: `m${m.id}` })), ...r.filter((x) => x.id < 0 || (!has.has(x.id) && came(x.id)))]);
        setCards((c) => [...t.findings, ...c.filter((f) => came(f.messageId) && !t.findings.some((x) => x.id === f.id))]);
        setRead(true);
        // This thread's own pick, else the active subscription.
        setSubId(t.subscriptionId ?? undefined);
      })
      .catch((e) => void (mine === gen.current && setError(e.message)));
  };

  useEffect(() => {
    gen.current++;
    setRows([]);
    setCards([]);
    setRead(false);
    setError(null);
    setSubId(undefined);
    void load();
    client.subscriptions().then(setSubs, () => setSubs([]));
  }, [stackId]);

  useLayoutEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [draft]);

  useLayoutEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [rows.length]);

  /** Ask about the layer you're on (unless you took its chip off), with what you attached. */
  function ask(text: string, chips: Snippet[] = []) {
    const t = combine(chips, text).trim();
    if (!t || sending.current) return;
    setDraft('');
    setSnippets([]);
    // What goes with it leaves the field now; the question keeps it, for a retry.
    onDetach(null);
    return put({ text: t, pr: scoped ? pr : null, attached });
  }

  async function put(q: Question) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    const mine = gen.current;
    const at = Math.floor(Date.now() / 1000);
    const key = `u${Date.now()}`;
    const shown = q.attached.map((a) => ({ ...a.ctx, label: a.label })) as ThreadMsg['context'];
    setRows((r) => [...r, { role: 'user', text: q.text, at, id: -1, pr: q.pr, context: shown, key, question: q }, { role: 'assistant', text: '', at, id: -2, pr: q.pr, context: [], key: 'pending', pending: true }]);
    try {
      const out = await api.ask(stackId, q.pr, q.text, subId, q.attached.map((a) => a.ctx));
      if (mine !== gen.current) return;
      // By id: a list read meanwhile may have them already.
      const pair = [out.asked.id, out.message.id];
      clock.current++;
      for (const id of pair) answered.current.set(id, clock.current);
      setRows((r) => [...r.filter((x) => !x.pending && x.key !== key && !pair.includes(x.id)), { ...out.asked, key: `m${out.asked.id}` }, { ...out.message, key: `m${out.message.id}`, followups: out.followups }]);
      setCards((c) => [...c.filter((f) => !out.findings.some((x) => x.id === f.id)), ...out.findings]);
    } catch (e) {
      if (mine !== gen.current) return;
      setRows((r) => r.filter((x) => !x.pending).map((x) => (x.key === key ? { ...x, failed: (e as Error).message } : x)));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  async function clear() {
    if (!rows.length) return;
    if (!(await askConfirm({ title: 'Clear the conversation?', body: "The stack's whole conversation with the reviewer goes. Kept findings stay; proposals from it go.", confirm: 'Clear', danger: true }))) return;
    try {
      gen.current++;
      await api.clearThread(stackId);
      setRows([]);
      setSubId(undefined);
      setCards([]);
      setRead(true);
      onChanged();
    } catch (e) {
      showError(e, "Couldn't clear the thread");
      // A list on its way was turned away for it: read it again.
      void load();
    }
  }

  const noSub = subs !== null && subs.length === 0;
  // In a phone's sheet the question had focus; with no model it's disabled, and focus would fall
  // out of the sheet: it goes to where you add a model instead.
  const addRef = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (noSub && sheet && (document.activeElement === document.body || document.activeElement === areaRef.current)) addRef.current?.focus({ preventScroll: true });
  }, [noSub, sheet]);
  const layer = pr === null ? null : (layers.find((l) => l.pr === pr) ?? null);
  const on = scoped ? layer : null;
  const sendLabel = sessionLabel ? `Send to ${sessionLabel}` : 'Send to session';

  return (
    <div className="panel-body sidechat review-thread">
      <header className="reviewer-head">
        <Icon name="sparkle" size={16} />
        <span className="grow">
          <span className="reviewer-title">Reviewer</span>
        </span>
        {rows.length > 0 && (
          <button className="btn ghost small" disabled={busy} onClick={clear}>
            Clear
          </button>
        )}
        {onHide && (
          <button className={sheet ? 'icon-btn round' : 'icon-btn'} onClick={onHide} aria-label={sheet ? 'Close the reviewer' : 'Hide the reviewer'} title={sheet ? 'Close' : 'Hide the reviewer'}>
            <Icon name={sheet ? 'close' : 'panel'} size={16} />
          </button>
        )}
      </header>
      {noSub && (
        <p className="panel-msg">
          The reviewer needs a model.{' '}
          <a ref={addRef} href="#settings/subscriptions">
            Add one under Settings → Subscriptions
          </a>
          .
        </p>
      )}
      {error && <p className="panel-msg">{error}</p>}
      <div className="sidechat-log" ref={logRef}>
        {!rows.length && read && subs !== null && !noSub && (
          <div className="sidechat-empty">
            <Icon name="sparkle" size={28} />
            <p className="title">{on ? `Ask about ${on.role || `#${on.pr}`}` : 'Ask about the stack'}</p>
            <div className="suggestions">
              {(on ? STARTERS_LAYER : STARTERS_STACK).map((s) => (
                <button key={s} className="sugg" disabled={busy} onClick={() => ask(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {rows.length > 0 && <div className="sidechat-spacer" aria-hidden />}
        {rows.map((m) => {
          const mine = cards.filter((c) => c.messageId === m.id);
          return (
            <div key={m.key} className={`sidechat-msg ${m.role}${m.pending ? ' sending' : ''}`}>
              {m.role === 'user' && <AskedOn m={m} layers={layers} />}
              <div className="sidechat-bubble">{m.role === 'assistant' ? m.pending ? <Thinking since={m.at * 1000} /> : <Markdown text={m.text} resolveHref={webHref} /> : m.text}</div>
              {m.failed && (
                <div className="msg-meta failed">
                  <span>Couldn't ask: {m.failed}</span>
                  <button
                    className="btn ghost small"
                    disabled={busy}
                    title={m.pr !== pr ? `Asks ${m.pr === null ? 'about the stack' : `about ${layers.find((l) => l.pr === m.pr)?.role || `#${m.pr}`}`} again, with what was attached` : undefined}
                    onClick={() => {
                      setRows((r) => r.filter((x) => x.key !== m.key));
                      void put(m.question ?? { text: m.text, pr: m.pr, attached: [] });
                    }}
                  >
                    Retry
                  </button>
                </div>
              )}
              {m.role === 'assistant' && !m.pending && (
                <div className="msg-actions">
                  <button
                    className="btn ghost small"
                    onClick={() =>
                      navigator.clipboard
                        ?.writeText(m.text)
                        .then(() => window.dispatchEvent(new CustomEvent('ah:toast', { detail: 'Copied' })))
                        .catch(() => showNotice('Copy failed', 'Select the text and copy it yourself.'))
                    }
                  >
                    Copy
                  </button>
                  <button className="btn ghost small" onClick={() => onSend(m.text)} title={`Send this to ${sessionLabel || 'the session'} to apply`}>
                    {sendLabel}
                  </button>
                  <button className="btn ghost small" onClick={() => onDecision(m.text.split('\n').find((x) => x.trim() && !x.startsWith('#'))?.replace(/^[-*]\s*/, '').slice(0, 300) ?? '')} title="Keep a decision the reviewer and the agent are held to">
                    Pin as decision
                  </button>
                </div>
              )}
              {mine.length > 0 && (
                <ul className="finding-list proposed-cards">
                  {mine.map((f) => (
                    <FindingRow
                      key={f.id}
                      f={f}
                      api={api}
                      stackId={stackId}
                      layers={layers}
                      onChanged={() => {
                        void load();
                        onChanged();
                      }}
                    />
                  ))}
                </ul>
              )}
              {m.followups?.length ? (
                <div className="suggestions">
                  {m.followups.map((f) => (
                    <button key={f.title + f.text} className="sugg" disabled={busy} onClick={() => (f.kind === 'session' ? onSend(f.text) : ask(f.text))} title={f.kind === 'session' ? sendLabel : 'Ask the reviewer'}>
                      {f.kind === 'session' ? `↗ ${f.title}` : f.title}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <form
        className="sidechat-compose"
        onSubmit={(e) => {
          e.preventDefault();
          // Still writing down what was said: it's asked once it's in (pressed again, it won't).
          if (mic.writing) mic.arm();
          else void ask(draft, snippets);
        }}
      >
        {subs && subs.length > 0 && (
          <SubscriptionPicker
            subs={subs}
            value={subId}
            title="Reviewer model"
            note="This thread keeps it"
            onPick={(id) => {
              setSubId(id);
              api.pickSubscription(stackId, id).catch((e) => showError(e, "Couldn't switch the reviewer"));
            }}
          />
        )}
        {(on || attached.length > 0) && (
          <div className="ctx-chips" aria-label="Asking about">
            {on && (
              <span className="ctx-chip scope" title={`${on.title}: the reviewer reads this layer first. Take it off to ask about the whole stack.`}>
                <span className="mono">{on.role || `#${on.pr}`}</span>
                <button type="button" className="chip-x" aria-label={`Ask about the whole stack, not ${on.role || `#${on.pr}`}`} onClick={() => setScoped(false)}>
                  <Icon name="close" size={12} />
                </button>
              </span>
            )}
            {attached.map((a) => (
              <span key={a.key} className="ctx-chip" title={a.ctx.kind === 'lines' ? `${a.ctx.path}:${a.ctx.start}–${a.ctx.end}` : a.ctx.kind === 'file' ? a.ctx.path : a.label}>
                <Icon name={a.ctx.kind === 'finding' ? 'flag' : a.ctx.kind === 'file' ? 'file' : 'diff'} size={12} />
                <span className="ellipsis">{a.label}</span>
                <button type="button" className="chip-x" aria-label={`Take off ${a.label}`} onClick={() => onDetach(a.key)}>
                  <Icon name="close" size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        {!on && layer && (
          <button type="button" className="btn ghost small rescope" onClick={() => setScoped(true)}>
            Asking about the whole stack · <span className="mono">{layer.role || `#${layer.pr}`}</span> again
          </button>
        )}
        <SnippetChips snippets={snippets} onChange={setSnippets} />
        <div className="sidechat-field">
          <textarea
            ref={areaRef}
            value={draft}
            disabled={noSub || busy}
            rows={1}
            enterKeyHint="send"
            placeholder={busy ? 'Reviewer is reading…' : attached.length ? 'Ask about these…' : on ? `Ask about ${on.role || `#${on.pr}`}…` : 'Ask about the stack…'}
            title="Shift+Enter for a new line"
            onChange={(e) => setDraft(e.target.value)}
            onPaste={pasteFiles(() => showNotice('The reviewer reads words', 'Paste the words instead, or attach the file to the conversation.'), (pasted) => setSnippets((l) => addSnippet(l, 'paste', pasted)))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (mic.writing) mic.arm();
                else void ask(draft, snippets);
              }
            }}
          />
          {/* As the app's reviewer box: while it listens the foot below has ✕ and ✓, and Ask steps aside;
              while what was said is written down, Ask waits (Return asks it once it's in). */}
          {!mic.listening && <ComposerMic mic={mic} />}
          {!mic.listening && (
            <button type="submit" className="send-btn" disabled={(!draft.trim() && !snippets.length) || noSub || busy || mic.writing} aria-label={busy ? 'Sending' : 'Ask'} title={busy ? 'Reviewer is reading…' : 'Ask'}>
              <Icon name="up" />
            </button>
          )}
        </div>
        <DictationHeard heard={mic.heard} />
        {mic.listening && <DictationFoot mic={mic} />}
      </form>
    </div>
  );
}
