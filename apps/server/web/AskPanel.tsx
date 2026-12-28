import { PHONE } from './sheet.tsx';
import { createContext, forwardRef, Suspense, useCallback, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { askMovedOn, type Gate, type HostApi, type Question, type QuestionAnswer, type Win } from './api.ts';
import { AhMenu, type MenuAction } from './AhMenu.tsx';
import { brief } from './answerShape.ts';
import { showError } from './ask.tsx';
import { landing, mayAnswer, nameOf, readable, RESTS, useAskCame, useAskShown, useRests } from './askGuard.ts';
import { asksAnew, byPointer, leftByPress, quiet, takesBack } from './pressAnswers.ts';
import { Coded } from './Coded.tsx';
import { uncoded } from './codeSpans.ts';
import { haptic } from './haptic.ts';
import { keyboardFirst } from './hardwareKeyboard.ts';
import { Icon } from './icons.tsx';
import { tellMovedOn } from './movedOn.ts';
import { Pressable } from './Pressable.tsx';
import { shortcutKeys } from './shortcuts.tsx';
import { useStanding } from './standing.ts';
import { useStill } from './still.ts';
import { useUnsent } from './unsent.ts';
import { useWordsVersion } from './useKeptWords.ts';
import { dropWords, keepWords, wordsOf } from './words.ts';

// Answering a waiting agent without its terminal: the agent's own question dialog
// (Claude's AskUserQuestion) as a form, a numbered permission picker as buttons,
// or Approve / Deny. Keyboard first: digits pick, arrows move, Space toggles,
// Enter submits. The server re-checks the screen before typing anything.
//
// Given the keyboard (opening a waiting session, Reply), the panel itself takes it, with
// nothing picked, as the app's RowCursor starts at nil (AskPanelView.swift): Space or Enter
// right then must not approve a prompt nobody has read. An arrow puts the cursor on a
// choice, a digit picks one, Esc goes back to the input. A key held or pressed again as the
// question changes never answers the new one (askGuard.ts), nor does a finger that taps twice
// (standing.ts).

export type AskHandle = { focus: (options?: FocusOptions) => boolean };

/** The keys of the choices on show, for while the panel itself has the keyboard (the app's AskKeyInput). */
type AskKeys = { current: ((e: KeyboardEvent<HTMLElement>) => void) | null };

/** Whether the press being handled may answer: `named` by its digit or in words, whatever the keyboard landed on. */
type May = (named?: boolean) => boolean;

/** What its answers carry while the request rests (askGuard.ts): nothing, or what says they take no press. */
const Rests = createContext<Partial<typeof RESTS>>({});

/** Hands the panel's keys to `handle` while this is mounted: the newest choices take them. */
function useAskKeys(keys: AskKeys | undefined, handle: (e: KeyboardEvent<HTMLElement>) => void) {
  const latest = useRef(handle);
  latest.current = handle;
  useEffect(() => {
    if (!keys) return;
    const h = (e: KeyboardEvent<HTMLElement>) => latest.current(e);
    keys.current = h;
    return () => {
      if (keys.current === h) keys.current = null;
    };
  }, [keys]);
}

type Props = {
  w: Win;
  client: HostApi;
  onAnswer: (w: Win, answer: 'approve' | 'deny') => void;
  onReply?: () => void;
  onUseTerminal?: () => void;
  /** Inbox cards and the terminal's: the card says itself what's asked. */
  compact?: boolean;
  /** A compact card that leaves the line over a question to the panel. */
  head?: boolean;
  /** The card around it takes no press while it's new there (the Inbox's), so the panel needn't. */
  guarded?: boolean;
  /** Whether the keyboard is in the panel, for what's left once the request is answered (`useKeyboardBack`). */
  held?: { current: boolean };
};

/** On the page itself: what had the keyboard has gone, and nobody took it. */
const adrift = () => !document.activeElement || document.activeElement === document.body;

/** A key still down from before isn't typed where the keyboard goes now: that begins with the next press. */
function dropHeld() {
  const drop = (e: globalThis.KeyboardEvent) => {
    if (!e.repeat) return removeEventListener('keydown', drop, true);
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  addEventListener('keydown', drop, true);
}

/** Once a request that had the keyboard is gone, the keyboard goes `back` to what you write in, not to the
 *  page (no finger here, where that would raise the on-screen keyboard). */
export function useKeyboardBack(held: { current: boolean }, asks: boolean, back: () => void) {
  useLayoutEffect(() => {
    if (asks || !held.current) return;
    held.current = false;
    if (!adrift() || !keyboardFirst()) return;
    dropHeld();
    back();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asks]);
}

export { cleanScreen, questionLine } from './screenText.ts';
import { readAsk } from './askView.ts';
import { lazyPage } from './hostReach.ts';
import { whenIdle } from './idle.ts';

/** What a screen in front of the prompt is about. */
const GATE_LABEL: Record<Gate['kind'], string> = {
  trust: 'Asks to trust this folder',
  signin: 'Needs you to sign in',
  setup: 'Needs setting up',
};
// The rest of such a screen is rare, and not in the page's first load: it comes once the page is idle.
const gates = () => import('./GateView.tsx');
const GateText = lazyPage(() => gates().then((m) => ({ default: m.GateText })));
const GateActions = lazyPage(() => gates().then((m) => ({ default: m.GateActions })));
const GateBack = lazyPage(() => gates().then((m) => ({ default: m.GateBack })));
if (typeof window !== 'undefined') whenIdle(() => [GateText, GateActions, GateBack].forEach((part) => part.fetch()));

/**
 * What a waiting agent asks, the same everywhere (the Inbox card, the GUI, the bar
 * under the terminal): what it wants, then the command it wants to run (as code,
 * with its own description) or its question.
 */
export function AskSummary({ w, id, onRead, aside }: { w: Win; id?: string; /** Puts the card aside, where it's over the terminal it speaks of. */ onRead?: () => void; /** It is aside: nobody sees it, or presses there. */ aside?: boolean }) {
  // The request it said that part of may be missing. Once that's no longer so its place stays empty, until the request
  // ends or is put aside: the answers right under it would all move up a row, and a press meant for one would give another.
  // By when it was asked, as another size of the window may give the same request another id.
  const [noted, setNoted] = useState<number | string | null>(null);
  const request = w.lastAskAt ?? w.askId ?? null;
  const parts = w.ask && !w.ask.gate ? readAsk(w.ask, w.detail, w.agent) : null;
  // With none of its answers in sight, DenyOnly says where to give one.
  // (`unseen` and not `cut`: only its end is on the screen, and all of it stands here.)
  const missing = !!w.ask && !!parts && (!!parts.cut || (!!w.ask.unseen && w.ask.cut !== false)) && !(w.denies && w.ask.unseen && !w.ask.options?.length);
  const now = missing ? request : aside ? null : noted;
  if (now !== noted) setNoted(now);
  if (!w.ask) return null;
  // A screen in front of the prompt is read whole: its words are the instructions.
  if (w.ask.gate)
    return (
      <div className="ask-summary" id={id}>
        <span className="card-kind">{GATE_LABEL[w.ask.gate.kind]}</span>
        <Suspense fallback={<div className="gate-text"><p>{w.ask.text}</p></div>}><GateText text={w.ask.text} gate={w.ask.gate} /></Suspense>
      </div>
    );
  if (!parts) return null;
  return (
    <div className="ask-summary" id={id}>
      {/* The question says it all when it asks to send what's listed under it. */}
      {!parts.review && <span className="card-kind">{parts.kind}</span>}
      {parts.description && <span className="ask-desc" dir="auto"><Coded text={parts.description} /></span>}
      {parts.question && <p className="ask-asked" dir="auto"><Coded text={parts.question} links /></p>}
      {parts.review && (
        <dl className="ask-review">
          {parts.review.map((r, i) => (
            <div key={i}>
              <dt dir="auto"><Coded text={r.question} links /></dt>
              <dd dir="auto"><Coded text={r.answer} /></dd>
            </div>
          ))}
        </dl>
      )}
      {parts.approves && <Approves key={parts.approves} text={parts.approves} command={!!parts.command} />}
      {(missing || (request !== null && noted === request)) && <CutNote onRead={onRead} gone={!missing} />}
    </div>
  );
}

/** Where the card is over the terminal it speaks of, the line itself makes way there. */
function CutNote({ onRead, gone }: { onRead?: () => void; /** Only its place: hidden from eyes, keys and screen readers alike. */ gone?: boolean }) {
  const icon = <Icon name="alert" size={16} />;
  const className = `ask-cut${gone ? ' gone' : ''}`;
  if (!onRead) return <p className={className} aria-hidden={gone || undefined}>{icon}Part of this may be missing. Read it in the terminal before you answer.</p>;
  return (
    <button type="button" className={className} aria-hidden={gone || undefined} data-harmless onClick={onRead}>
      {icon}
      <span>Part of this may be missing. <u>Read it in the terminal</u></span>
    </button>
  );
}

const terminalTextOf = (w: Win) => (w.ask && !w.ask.gate ? readAsk(w.ask, w.detail, w.agent).context : undefined);

/** Everything else the screen says, on request, under the answers: what they approve stays right above them. */
export function TerminalText({ w }: { w: Win }) {
  const context = terminalTextOf(w);
  if (!context) return null;
  return (
    <details className="ask-raw">
      <summary>Show terminal text</summary>
      <pre className="ask-box ask-context code">{context}</pre>
    </details>
  );
}

/** What an answer approves, open right above the answers, on a band from edge to edge of the card: about eight lines, and a button that says how many there are when that isn't all. */
function Approves({ text, command }: { text: string; command: boolean }) {
  const box = useRef<HTMLPreElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || open) return;
    const measure = () => setMore(el.scrollHeight > el.clientHeight + 1);
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, [open]);
  const lines = text.split('\n').length;
  return (
    <div className="ask-band">
      <pre className={`ask-command ${open ? 'open' : more ? 'clipped' : ''}`} id={id} ref={box} dir="ltr" tabIndex={open ? 0 : undefined}>
        {command && (
          <span className="prompt" aria-hidden>
            ${' '}
          </span>
        )}
        {text}
      </pre>
      {(more || open) && (
        <button type="button" className="ask-all" data-harmless aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : lines > 8 ? `Show all ${lines} lines` : 'Show all'}
        </button>
      )}
    </div>
  );
}

export const AskPanel = forwardRef<AskHandle, Props>(function AskPanel({ w, client, onAnswer, onReply, onUseTerminal, compact, head = !compact, guarded, held }, ref) {
  const ask = w.ask;
  const root = useRef<HTMLDivElement>(null);
  const keys = useRef<AskKeys['current']>(null);
  const id = useId();
  useImperativeHandle(ref, () => ({
    focus: (options) => {
      root.current?.focus(options);
      return !!root.current;
    },
  }));
  const shown = useAskShown(w);
  const since = useAskCame(w);
  const standing = useStanding(w, guarded);
  // (`guarded`: the card around it does this already.)
  const nowhere = useRef<HTMLDivElement>(null);
  useStill(guarded ? nowhere : root, w);
  const rests = useRests(w);
  // When the keyboard came to the panel, and to the choice in it that it's on.
  const came = useRef(-Infinity);
  const landed = useRef(-Infinity);
  const may: May = (named = false) => readable(...since()) && mayAnswer(shown, came.current, named ? came.current : landed.current);
  // An answer goes once it's sent, and the next question takes its place: the keyboard stays with the
  // panel, on none of its choices, as when it first came.
  const own = useRef(false);
  const inside = held ?? own;
  const hold = useCallback(() => {
    // In a card that takes no press yet, the keyboard is the card's to give back (Inbox.tsx OpenNeed). Kept here too,
    // whichever of the two came first would have it.
    if (root.current?.closest('[inert]')) inside.current = false;
    if (!inside.current || !adrift()) return;
    root.current?.focus({ preventScroll: true });
    takesBack(root.current);
  }, [inside]);
  useLayoutEffect(hold);
  const asking = nameOf(w);
  useLayoutEffect(() => asksAnew(root.current), [asking]);
  if (!ask) return null;
  const options = ask.options ?? [];
  // It has a way to the terminal of its own.
  const denyOnly = !options.length && w.denies;
  const dialog = ask.kind === 'choice' && !ask.questions?.length ? ask.dialog : undefined;
  // Declines the question; the conversation goes on in words, so the box gets the keyboard.
  const asks = dialog?.question ?? ask.questions?.[0]?.question;
  const chat = asks && onReply ? () => client.chatAboutQuestions(w.uid, asks, w.askId).then(onReply, (e) => showError(e, "Couldn't open the chat")) : undefined;
  const form = ask.kind === 'choice' && !!(ask.questions?.length || dialog);
  const progress = dialog && dialog.total > 1 ? `Question ${Math.min(dialog.answered + 1, dialog.total)} of ${dialog.total}` : undefined;
  const asked = form ? (ask.questions?.length ? ask.questions : dialog ? [dialog] : []).map((_, i) => `${id}-q${i}`).join(' ') : compact ? undefined : `${id}-ask`;

  return (
    <div
      className={`ask-panel ${compact ? 'compact' : ''}`}
      ref={root}
      tabIndex={-1}
      role="group"
      aria-label={`${w.title} needs you`}
      aria-describedby={asked}
      {...standing}
      onClickCapture={(e) => {
        // A finger never gets here (styles.css): a key's click, or a screen reader's.
        if (rests && (e.target as Element).closest('[data-rests]')) {
          e.preventDefault();
          e.stopPropagation();
        } else standing.onClickCapture?.(e);
      }}
      onSubmitCapture={(e) => {
        if (!rests) return;
        e.preventDefault();
        e.stopPropagation();
      }}
      onFocusCapture={(e) => {
        inside.current = true;
        landed.current = landing();
        if (!e.currentTarget.contains(e.relatedTarget)) came.current = landed.current;
      }}
      onBlurCapture={({ target, relatedTarget }) => {
        if (leftByPress() && !root.current?.contains(relatedTarget)) inside.current = false;
        // Left by you, not because the choice it was on went, or can't be pressed while the answer is on its way.
        requestAnimationFrame(() => {
          if (target.isConnected && !target.matches(':disabled') && !root.current?.contains(document.activeElement)) inside.current = false;
        });
      }}
      onKeyDown={(e) => {
        const target = e.target as HTMLElement;
        const plain = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
        if (e.key === 'Escape' && plain && onReply && target.tagName !== 'INPUT') {
          e.preventDefault();
          onReply();
          return;
        }
        // A choice with the keyboard handles its own keys; these are the panel's, before any is.
        if (target !== e.currentTarget) return;
        if ((e.key === 'Enter' || e.key === ' ') && plain) {
          e.preventDefault();
          // Nothing to approve without words: Enter is Reply, as in the app.
          if (!form && !options.length && !ask.gate && !w.answerable && !w.denies) onReply?.();
          return;
        }
        // Not by a digit, after a press: the arrows go to a choice first. (Ctrl+Enter sends a form from anywhere.)
        if (quiet(target) && !/^Arrow/.test(e.key) && !(e.key === 'Enter' && (e.ctrlKey || e.metaKey))) return;
        keys.current?.(e);
      }}
    >
      <Rests.Provider value={rests ? RESTS : {}}>
      {!compact && !form && <AskSummary w={w} id={`${id}-ask`} />}
      {/* The question says itself that it's asked: the only line over it is which of them this is. */}
      {head && progress && <span className="ask-progress">{progress}</span>}
      {ask.kind === 'choice' && ask.questions?.length ? (
        // Its picks are for this request: another one, however alike, starts afresh.
        <QuestionForm key={[w.askId, ...ask.questions.map((q) => q.question)].join('\n')} keptAs={{ base: client.base, uid: w.uid, id: `${w.askId ?? ''} ${ask.questions.map((q) => q.question).join(' ').slice(0, 300)}`, on: w.runsOn?.id }} keys={keys} may={may} onState={hold} labelId={id} questions={ask.questions} onSubmit={(answers) => tellMovedOn(w, client.answerQuestions(w.uid, answers, w.askId))} onChat={chat} onUseTerminal={onUseTerminal} />
      ) : dialog ? (
        <QuestionForm
          // As above: the same words with other rows are another request, and a pick is a row's number.
          // Nor is it the form above gone on: this one starts from what's ticked in the terminal.
          key={['begun', w.askId, dialog.question].join('\n')}
          keys={keys}
          may={may}
          onState={hold}
          labelId={id}
          questions={[{ question: dialog.question, multiSelect: dialog.multiSelect, options: dialog.options }]}
          initial={[dialog.options.flatMap((o, i) => (o.checked ? [i] : []))]}
          progress={head ? undefined : progress}
          more={dialog.total > 1}
          onSubmit={([answer]) => tellMovedOn(w, client.answerQuestion(w.uid, dialog.question, answer, w.askId))}
          onChat={chat}
          onUseTerminal={onUseTerminal}
        />
      ) : (
        <>
          {ask.gate && <Suspense><GateActions w={w} client={client} gate={ask.gate} /></Suspense>}
          {options.length > 0 ? (
            // Keyed by the prompt: the next prompt is a fresh set of buttons, never the last one's "sent" state. By its
            // name, not its words: a clock in them would build the answer anew under the keyboard, and Enter would never reach it.
            <ScreenChoices key={`${nameOf(w)}\n${options.map((o) => o.label).join('\n')}`} keys={keys} may={may} w={w} client={client} options={options} />
          ) : ask.gate ? null : w.answerable ? (
            // Keyed by the prompt: the keyboard isn't left on the last one's Approve.
            <ApproveDeny key={w.askId ?? ask.text} keys={keys} may={may} onApprove={() => onAnswer(w, 'approve')} onDeny={() => onAnswer(w, 'deny')} />
          ) : w.denies ? (
            <DenyOnly key={w.askId ?? ask.text} w={w} may={may} keyed={!guarded} onDeny={() => onAnswer(w, 'deny')} onTerminal={onUseTerminal} />
          ) : (
            onReply && (
              <div className="actions">
                <button className="btn primary" data-harmless aria-keyshortcuts={shortcutKeys('reply')} onClick={onReply}>
                  Reply
                </button>
              </div>
            )
          )}
          {ask.gate?.back || (onUseTerminal && !denyOnly) || !compact ? (
            <div className="actions">
              {ask.gate?.back && <Suspense><GateBack w={w} client={client} rests={rests ? RESTS : {}} /></Suspense>}
              <MoreWays onUseTerminal={denyOnly ? undefined : onUseTerminal} text={compact ? undefined : terminalTextOf(w)} />
            </div>
          ) : null}
        </>
      )}
      </Rests.Provider>
    </div>
  );
});

const onAPhone = () => matchMedia(PHONE).matches && matchMedia('(pointer: coarse)').matches;

/**
 * Where a yes is given that can't be given here, and why; `button`: whether its terminal on this device is a way to it.
 * A finger scrolls Claude Code's dialog up to its first line, seen with the real one. Codex's doesn't scroll, and others'
 * aren't known to: on a phone, whose terminal can't be made wider, those are approved on a computer. Nor is wider said
 * to be enough for any but Claude: Codex leaves the middle of a long command out of a wide terminal too.
 */
function whereToApprove({ agent, ask }: Pick<Win, 'agent' | 'ask'>): { words: string; button: boolean } {
  if (!ask?.unseen) return { words: "Approve this one in its terminal: its answers aren't in sight here.", button: true };
  const why = ask.cut ? 'only part of it is in sight here' : 'part of it may be missing here';
  const claude = agent === 'claude';
  if (onAPhone()) return claude ? { words: `Scroll up in its terminal to see the whole request, then approve it there: ${why}.`, button: true } : { words: `See the whole request and approve it on a computer: ${why}.`, button: false };
  return { words: `${claude ? 'Open its terminal wider to see the whole request' : 'See the whole request in its terminal'}, then approve it there: ${why}.`, button: true };
}

/** Where a yes can only be given in the terminal: which answer Enter would pick, or all of what's asked (`unseen`), isn't in sight. Deny's key only says no. */
export function DenyOnly({ w, may, keyed, onDeny, onTerminal }: { w: Win; may: May; /** On its session's page, which takes Deny's keys. */ keyed?: boolean; onDeny: () => void; /** Opens its terminal; none where that's what you're looking at. */ onTerminal?: () => void }) {
  const { words, button } = whereToApprove(w);
  const rests = useRests(w);
  return (
    <>
      <p className="ask-asked">{words}</p>
      <div className="actions">
        <Pressable
          {...(rests && RESTS)}
          className="btn"
          aria-keyshortcuts={keyed ? shortcutKeys('deny') : undefined}
          onClick={() => {
            if (!may()) return;
            haptic('threshold');
            onDeny();
          }}
        >
          Deny
        </Pressable>
        {onTerminal && button && <Pressable className="btn" data-harmless onClick={onTerminal}>Open terminal</Pressable>}
      </div>
    </>
  );
}

/** Approve / Deny. With the keyboard, ←/↑ go to Approve and →/↓ to Deny, from the panel too; Enter presses the one you're on. */
function ApproveDeny({ keys, may, onApprove, onDeny }: { keys: AskKeys; may: May; onApprove: () => void; onDeny: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const rests = useContext(Rests);
  const move = (e: KeyboardEvent<HTMLElement>) => {
    const to = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? 0 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
    if (to < 0 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    e.preventDefault();
    box.current?.querySelectorAll<HTMLElement>('button')[to]?.focus();
  };
  useAskKeys(keys, move);
  return (
    <div className="actions" ref={box} onKeyDown={move}>
      {/* Felt as pressed, not as taken: the host may still refuse it. Approve a tap, Deny a firm one. */}
      <Pressable
        {...rests}
        className="btn primary"
        aria-keyshortcuts={shortcutKeys('approve')}
        onClick={() => {
          if (!may()) return;
          haptic('tap');
          onApprove();
        }}
      >
        Approve
      </Pressable>
      <Pressable
        {...rests}
        className="btn"
        aria-keyshortcuts={shortcutKeys('deny')}
        onClick={() => {
          if (!may()) return;
          haptic('threshold');
          onDeny();
        }}
      >
        Deny
      </Pressable>
    </div>
  );
}

/** The key its own window takes for an answer ("No, and tell Claude what to do differently (esc)"): Escape does something else here. */
const TERMINAL_KEY = /\s*\(esc\)$/i;

/** An answer that lets the agent go ahead ("Yes", "Allow once", "Submit answers"), as its picker words it. */
const AGREES = /^(yes|allow|approve|accept|proceed|continue|run|trust|submit)\b/i;

/**
 * A permission picker's rows as buttons. Digits pick while focus is here, by the row's place where its own key is a letter
 * (Codex's "Yes, proceed (y)"). That letter picks only from a row: on the question it's the first of a message.
 * Once one is sent the rows are aria-disabled, not disabled: focus stays on the answer
 * instead of falling to the page until the prompt goes.
 */
function ScreenChoices({ keys, may, w, client, options }: { keys: AskKeys; may: May; w: Win; client: HostApi; options: Array<{ key: string; label: string; description?: string }> }) {
  const [sent, setSent] = useState<string | null>(null);
  const rests = useContext(Rests);
  const group = useRef<HTMLDivElement>(null);
  // If the same prompt is still up a while later, the key didn't take: allow another try.
  useEffect(() => {
    if (!sent) return;
    const t = setTimeout(() => setSent(null), 4000);
    return () => clearTimeout(t);
  }, [sent]);
  const pick = async (key: string) => {
    if (sent || !may()) return;
    haptic('selection');
    setSent(key);
    try {
      await tellMovedOn(w, client.choose(w.uid, key, w.askId));
    } catch (e) {
      setSent(null);
      if (!askMovedOn(e)) showError(e, "Couldn't answer");
    }
  };
  // A click answers at once, so an answer looks like what it is: a button. A yes is the card's one filled one.
  const lead = AGREES.test(options[0]?.label ?? '');
  const byDigit = (key: string) => (/^\d$/.test(key) ? options.find((o) => o.key === key) ?? options[Number(key) - 1] : undefined);
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey || !group.current) return;
    const hit = byDigit(e.key) ?? (group.current.contains(e.target as Node) ? options.find((o) => o.key === e.key.toLowerCase()) : undefined);
    if (hit) {
      e.preventDefault();
      void pick(hit.key);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      // From the panel (no choice yet) either arrow lands on the first.
      e.preventDefault();
      moveFocus(group.current, e.key === 'ArrowDown' ? 1 : -1);
    }
  };
  useAskKeys(keys, onKey);
  return (
    <div className={`ask-options ${brief(options.map((o) => o.label))}`} role="group" aria-label="Choices" ref={group} onKeyDown={onKey}>
      {options.map((o, i) => (
        <button key={o.key} className={`ask-option ${i === 0 ? 'first' : ''} ${i === 0 && lead ? 'lead' : ''} ${sent === o.key ? 'on' : ''}`} aria-disabled={!!sent || undefined} {...rests} onClick={() => void pick(o.key)}>
          <kbd>{o.key.startsWith('nav:') || byDigit(`${i + 1}`) === o ? i + 1 : o.key.toUpperCase()}</kbd>
          <span className="ask-row-text">
            <span className="ask-label" dir="auto"><Coded text={o.label.replace(TERMINAL_KEY, '')} /></span>
            {o.description && <span className="ask-desc" dir="auto"><Coded text={o.description} /></span>}
          </span>
        </button>
      ))}
    </div>
  );
}

function moveFocus(container: HTMLElement, step: 1 | -1) {
  const items = [...container.querySelectorAll<HTMLElement>('[data-row]:not([disabled]), .ask-option:not([disabled])')];
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next = items[Math.max(0, Math.min(items.length - 1, at + step))];
  next?.focus();
}

type Draft = { picked: number[]; text: string; other: boolean };

/** The agent's questions as one form. One single-choice question answers on the pick, like the dialog itself. */
/** The second ways out of a question, behind one quiet button: the answers are what the card is for. */
function MoreWays({ onChat, onUseTerminal, text }: { onChat?: () => void; onUseTerminal?: () => void; /** What else the agent's screen says, shown under the button. */ text?: string }) {
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const items: MenuAction[] = [
    ...(onChat ? [{ id: 'chat', label: 'Chat about this', icon: <Icon name="reply" size={16} />, onAction: onChat }] : []),
    ...(onUseTerminal ? [{ id: 'terminal', label: 'Answer in terminal', icon: <Icon name="terminal" size={16} />, onAction: onUseTerminal }] : []),
    ...(text ? [{ id: 'read', label: read ? 'Hide terminal text' : 'Show terminal text', icon: <Icon name="file" size={16} />, onAction: () => setRead(!read) }] : []),
  ];
  if (!items.length) return null;
  return (
    <>
      {/* Its keys are its own: a digit or an arrow in it never reaches the answers. */}
      <span className="ask-more" onKeyDown={(e) => open && e.stopPropagation()}>
        <button ref={button} type="button" className="ask-way-out" data-harmless aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
          More ways to answer
        </button>
        <AhMenu label="More ways to answer" trigger={button} align="start" open={open} onOpenChange={setOpen} sheet={matchMedia('(max-width: 760px)').matches} items={items} />
      </span>
      {read && text && <pre className="ask-box ask-context code">{text}</pre>}
    </>
  );
}

export function QuestionForm({ keptAs, keys, may = () => true, onState, labelId, questions, initial, progress, more, onSubmit, onChat, onUseTerminal }: {
  /** Whose questions: what's typed is kept on this device under it (words.ts), until it's answered. */
  keptAs?: { base: string; uid: string; id: string; on?: string };
  /** The panel's keys, taken while it has the keyboard and no row does. */
  keys?: AskKeys;
  may?: May;
  /** The answer is sent, or refused: the choices are gone, or there again. */
  onState?: () => void;
  /** Ids for the questions' words (`<labelId>-q<n>`), which the panel is described by. */
  labelId?: string;
  questions: Question[];
  /** Options already ticked (a multi choice half answered in the terminal). */
  initial?: number[][];
  /** "Question 2 of 3", when the dialog is answered one question at a time. */
  progress?: string;
  /** Other questions come before or after this one: a pick moves on to the next. */
  more?: boolean;
  onSubmit: (a: QuestionAnswer[]) => Promise<unknown>;
  onChat?: () => void;
  onUseTerminal?: () => void;
}) {
  const rests = useContext(Rests);
  const fresh = () => questions.map((_, i) => ({ picked: initial?.[i] ?? [], text: '', other: false }));
  const [drafts, setDraftsState] = useState<Draft[]>(fresh);
  // Keys arrive faster than renders ("1" then "3"): every update reads the latest drafts.
  const latest = useRef(drafts);
  const setDrafts = (next: Draft[]) => {
    latest.current = next;
    setDraftsState(next);
    if (!keptAs) return;
    // Words only: a pick is a press, made again.
    const text = next.map((d) => d.text.trim()).filter(Boolean).join('\n');
    if (text) keepWords({ kind: 'answer', ...keptAs, text, data: next.map((d) => d.text) });
    else dropWords('answer', keptAs.base, keptAs.uid, keptAs.id);
  };
  // Typed before the page closed: there again, for you to send.
  const beside = useWordsVersion();
  useEffect(() => {
    const words = keptAs && (wordsOf('answer', keptAs.base, keptAs.uid, keptAs.id)?.data as string[] | undefined);
    if (words && latest.current.every((d) => !d.text)) setDrafts(latest.current.map((d, i) => (words[i]?.trim() ? { ...d, text: words[i], other: true } : d)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beside]);
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  // Half answered: a pick of yours, or words.
  useUnsent(state !== 'sent' && drafts.some((d, i) => !!d.text.trim() || String(d.picked) !== String(initial?.[i] ?? [])));
  useLayoutEffect(() => onState?.(), [state, onState]);
  const form = useRef<HTMLFormElement>(null);
  const instant = questions.length === 1 && !questions[0].multiSelect;
  // A lone question's pick is the answer, sent at once: buttons. Radios and boxes are for what you
  // pick and then submit, or move on from.
  const acts = instant && !more;
  const answered = (d: Draft, q: Question) => (q.multiSelect ? d.picked.length > 0 || (d.other && !!d.text.trim()) : d.picked.length === 1 || (d.other && !!d.text.trim()));
  const complete = questions.every((q, i) => answered(drafts[i], q));

  const sending = useRef(false);
  const submit = async (next = latest.current) => {
    if (sending.current) return;
    if (!questions.every((q, i) => answered(next[i], q))) return;
    sending.current = true;
    setState('sending');
    try {
      // A typed answer to a single choice replaces the pick; multi choice keeps both.
      await onSubmit(next.map((d, i) => ({ picked: d.other && !questions[i].multiSelect ? [] : d.picked, ...(d.other && d.text.trim() ? { text: d.text.trim() } : {}) })));
      setState('sent');
      if (keptAs) dropWords('answer', keptAs.base, keptAs.uid, keptAs.id);
    } catch (e) {
      sending.current = false;
      setState('idle');
      if (!askMovedOn(e)) showError(e, "Couldn't answer");
    }
  };

  const update = (qi: number, fn: (d: Draft) => Draft) => {
    const next = latest.current.map((d, i) => (i === qi ? fn(d) : d));
    setDrafts(next);
    return next;
  };

  /** Single choice: the pick replaces any typed answer, then focus moves to the next question. */
  const choose = (qi: number, oi: number) => {
    if (!may()) return;
    const q = questions[qi];
    if (q.multiSelect) {
      update(qi, (d) => ({ ...d, picked: d.picked.includes(oi) ? d.picked.filter((p) => p !== oi) : [...d.picked, oi] }));
      return;
    }
    const next = update(qi, (d) => ({ ...d, picked: [oi], other: false }));
    if (instant) void submit(next);
    else focusQuestion(qi + 1);
  };

  const focusQuestion = (qi: number) => {
    requestAnimationFrame(() => {
      const next = form.current?.querySelector<HTMLElement>(`[data-q="${qi}"] [data-row]`);
      if (next || !byPointer()) return (next ?? form.current?.querySelector<HTMLElement>('.ask-submit'))?.focus();
      const panel = form.current?.closest<HTMLElement>('.ask-panel') ?? null;
      panel?.focus({ preventScroll: true });
      takesBack(panel);
    });
  };

  // Parents key the form by its questions, so a new question set remounts it.

  /** The form's keys, from a row in it, or from the panel before any row has the keyboard. */
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (!form.current) return;
    const target = e.target as HTMLElement;
    const typing = target.tagName === 'INPUT';
    if ((e.key === 'Enter' && (e.metaKey || e.ctrlKey)) || (typing && e.key === 'Enter')) {
      e.preventDefault();
      const open = latest.current.findIndex((d, i) => !answered(d, questions[i]));
      if (!may(true)) return;
      if (open < 0) void submit();
      else focusQuestion(open);
      return;
    }
    if (typing) {
      if (e.key === 'Escape') (target.closest('[data-q]')?.querySelector('[data-row]') as HTMLElement | null)?.focus();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    // On a button a press left it on (the other ways' menu): as on the panel, an arrow comes first.
    if (quiet(target) && !/^Arrow/.test(e.key)) return;
    const qEl = target.closest<HTMLElement>('[data-q]');
    const qi = qEl ? Number(qEl.dataset.q) : latest.current.findIndex((d, i) => !answered(d, questions[i]));
    const q = questions[qi];
    if (q && /^[1-9]$/.test(e.key)) {
      const n = Number(e.key) - 1;
      e.preventDefault();
      if (n < q.options.length) choose(qi, n);
      else if (n === q.options.length) (form.current?.querySelector(`[data-q="${qi}"] .ask-other-row`) as HTMLElement | null)?.click();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      moveFocus(form.current, e.key === 'ArrowDown' ? 1 : -1);
    }
  };
  useAskKeys(keys, onKey);

  if (state === 'sent') return <p className="muted small ask-sent">Answer sent.</p>;

  return (
    <form
      ref={form}
      className="ask-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (may()) void submit();
      }}
      onKeyDown={onKey}
    >
      {progress && <span className="ask-progress muted small">{progress}</span>}
      {questions.map((q, qi) => {
        const d = drafts[qi];
        return (
          <fieldset key={qi} className="ask-question" data-q={qi}>
            <legend>
              <span className="ask-text" dir="auto" id={labelId && `${labelId}-q${qi}`}>
                <Coded text={q.question} links />
              </span>
              {q.multiSelect && <span className="muted small"> Pick any.</span>}
            </legend>
            <div role={q.multiSelect || acts ? 'group' : 'radiogroup'} aria-label={uncoded(q.question)} className={`ask-rows ${acts ? 'acts' : ''}`}>
              {q.options.map((o, oi) => {
                const on = d.picked.includes(oi);
                return (
                  <button
                    type="button"
                    key={oi}
                    data-row
                    role={acts ? undefined : q.multiSelect ? 'checkbox' : 'radio'}
                    aria-checked={acts ? undefined : on}
                    className={`ask-row ${on ? 'on' : ''}`}
                    disabled={state !== 'idle'}
                    {...rests}
                    onClick={() => choose(qi, oi)}
                  >
                    <kbd>{oi + 1}</kbd>
                    {!acts && <span className={`ask-mark ${q.multiSelect ? 'box' : ''}`} aria-hidden />}
                    <span className="ask-row-text">
                      <span className="ask-label" dir="auto"><Coded text={o.label} /></span>
                      {o.description && <span className="ask-desc" dir="auto"><Coded text={o.description} /></span>}
                    </span>
                  </button>
                );
              })}
              <div className="ask-own">
                <div className={`ask-row ask-other ${d.other ? 'on' : ''}`}>
                  <button
                    type="button"
                    data-row
                    className="ask-other-row"
                    aria-expanded={d.other}
                    disabled={state !== 'idle'}
                    {...rests}
                    onClick={() => {
                      update(qi, (x) => ({ ...x, other: true, picked: q.multiSelect ? x.picked : [] }));
                      requestAnimationFrame(() => (form.current?.querySelector(`[data-q="${qi}"] input`) as HTMLInputElement | null)?.focus());
                    }}
                  >
                    <kbd>{q.options.length + 1}</kbd>
                    {!acts && <Icon name="edit" size={16} />}
                    {!d.other && <span className="ask-label">Something else…</span>}
                  </button>
                  {d.other && (
                    <input
                      className="ask-input"
                      value={d.text}
                      placeholder="Type your answer"
                      aria-label={`Your answer to: ${uncoded(q.question)}`}
                      disabled={state !== 'idle'}
                      onChange={(e) => update(qi, (x) => ({ ...x, text: e.target.value.replace(/[\r\n]+/g, ' ') }))}
                    />
                  )}
                </div>
                {/* A lone question is sent by its answer: your own words have a button once there are any. */}
                {acts && d.other && d.text.trim() && (
                  <button type="submit" className="btn primary" disabled={state !== 'idle'} {...rests}>
                    Answer
                  </button>
                )}
              </div>
            </div>
          </fieldset>
        );
      })}
      <div className="actions">
        {!instant && (
          <button type="submit" className="btn primary ask-submit" disabled={!complete || state !== 'idle'} {...rests} title="Submit (Ctrl+Enter)">
            {state === 'sending' ? 'Sending…' : questions.length > 1 ? 'Submit answers' : 'Submit'}
          </button>
        )}
        {instant && state === 'sending' && <span className="muted small">Sending…</span>}
        <MoreWays onChat={onChat} onUseTerminal={onUseTerminal} />
      </div>
    </form>
  );
}
