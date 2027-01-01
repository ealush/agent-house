import { Stay } from '../stay.ts';
// The session as a GUI: a separate component tree that never touches the terminal.
// It renders the agent's typed event stream (server/feed) and talks back through
// the same send/answer API the terminal path uses.
import { forwardRef, memo, startTransition, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type WheelEvent as ReactWheelEvent } from 'react';
import type { FeedPrompt, ToolResult, ToolCall } from '../../server/feed/schema.ts';
import { AskPanel, useKeyboardBack, type AskHandle } from '../AskPanel.tsx';
import type { SurfaceHandle, SurfaceProps } from '../surface.ts';
import type { HistoryItem, HostApi, SnapshotInfo } from '../api.ts';
import type { SessionChipInfo } from '../mentions.ts';
import { askConfirm, showError, showNotice } from '../ask.tsx';
import { age, look } from '../agents.ts';
import { AgentLogo } from '../logos.tsx';
import { AhMark, Icon } from '../icons.tsx';
import { clock } from '../dates.ts';
import { copyText } from '../selection.ts';
import { failedSends, flights, removeOutgoing, useOutbox, type Outgoing } from '../outbox.ts';
import { onWords, wordsVersion } from '../words.ts';
import { NotSent, type KeptAside } from './NotSent.tsx';
import { adopt, arrived, isDelivering } from '../outboxFeed.ts';
import { uploadWords } from '../outboxQueue.ts';
import { calm, spring } from '../motion.ts';
import { blockText, sameList, type Item } from './reducer.ts';
import { ahLabel, fromPeek, fromWhat, isOutsideAgent, isUnknown } from '../messageFrom.ts';
import { OutsideName } from '../outsideAgent.tsx';
import { ClaimedAvatar } from '../claimedAvatar.tsx';
import { SENDER_UNKNOWN } from '../senderUnknown.ts';
import { useFeed, type Older } from './useFeed.ts';
import { useTurn, type Turn } from '../turn.ts';
import { useStepsHidden } from './steps.ts';
import { projector, type Block } from './reducer.ts';
import { GuiContext, useGui, type GuiActions } from './context.ts';
import { ChangesButton, TurnChanges } from './TurnChanges.tsx';
import { turnEdits } from './turnEdits.ts';
import { GroupView, PartView, UserParts, UserText, grouped, sameResults } from './router.tsx';
import { AwaitingTool, editKind, TurnLive } from './tools.tsx';
import { WorkingTime } from '../WorkingTime.tsx';
import { callsAsked, NO_CALLS } from './callsAsked.ts';
import { feedHeight, toFeedEnd } from './feedHeight.ts';
import { MessageRail, type RailItem } from './MessageRail.tsx';
import { Glyph } from './glyphs.tsx';
import { readAsk } from '../askView.ts';
import { arrivedAt, isLed } from '../asks.ts';
import { useAsked } from '../asked.ts';
import { AskedHere } from './AskedHere.tsx';
import { haptic } from '../haptic.ts';
import { AfterABeat } from '../loadingStates.tsx';
import { AhMenu, type MenuEntry } from '../AhMenu.tsx';
import { toast } from '../toast.tsx';
import { markJump } from './jumpMark.ts';
import { useQuoteGo } from './useQuoteGo.ts';
import { unfold } from './ReplyTable.tsx';
import { installSwipeQuote } from './swipeQuote.ts';
import { quoteOwn } from '../quoteOwn.ts';
import { useBlockReactions } from './BlockReactions.tsx';
import { MESSAGES, room } from './room.ts';
import { every } from '../poll.ts';
import { FilePreview } from '../FilePreview.tsx';
import { HostFeaturesContext } from '../ModelPicker.tsx';
import { HOST_FILES, SESSION_THERE } from '../machines.ts';
import { useWorks } from '../useMachine.ts';
import { useBriefly } from '../useBriefly.ts';
import { readingId, toggleReading } from '../readAloud.ts';
import { ReviewContext } from '../reviewContext.ts';
import { reviewLabel, type ReviewRef } from '../reviewLinks.ts';
import { openPullReview, useReviewRepoList, useReviewRepos } from '../pullLinks.ts';
import { homeRepo } from '../barePulls.ts';
import { runCommand } from '../shortcuts.ts';
import { shortcutTitle } from '../shortcuts.tsx';

const UNAVAILABLE: Record<string, string> = {
  'no-transcript': 'The conversation will appear here once the agent starts writing it.',
  'no-adapter': 'This agent has no GUI view yet. Use the terminal.',
  'not-found': 'This session is gone.',
};

/**
 * A mount (reload, split, moving a pane) draws the newest blocks first and the
 * older ones in the background, so what is on screen paints without waiting for
 * markdown that is scrolled out of view.
 */
const FIRST_BLOCKS = 16;
const MORE_BLOCKS = 40;

const time = (at: number) => (at ? clock(at) : '');

/** Where you were reading in each session (SES-07): the message at the top of the room and how far below
 *  its top it sat; none at the end. Kept on this device (the app keeps it across a relaunch): a reload, a
 *  closed tab and a PWA opened again included. */
type Place = { seq: number; at: number };
/** The line you're reading, by what it can be found by again: its message, and in the order they're tried, the parts of
 *  it and the messages after it. A page of earlier messages may begin in the middle of an agent's turn, which is one
 *  message with what was here then, under another number. `end`: how far the feed's end was. */
type Anchor = Place & { near: { part: string; at: number }[]; end: number };
/** Closer to the top than this, earlier messages are read. */
const OLDER_NEAR = 200;
/** A long turn's steps fold into a line, and pages of them leave the view where it is, near the top: this many go in,
 *  not the whole conversation, and your next gesture asks for more (the app's). */
const OLDER_FEW = 4;
/** A wheel that rested this long starts another gesture. */
const GESTURE_MS = 300;
/** What that line takes of the chat's room, and a little: out of sight by no more, it would come and go by turns, each time making the room for the other. */
const KEPT_LINE = 64;
/** A jump gives up on a message further back after this many failures. */
const JUMP_FAILURES = 5;
const OLDER_SAYS: Record<Older, string> = { idle: 'Earlier messages', loading: 'Loading…', failed: "Couldn't load earlier messages. Try again" };
const PLACES = 'ah.places';
const places: Map<string, Place> = (() => {
  try {
    return new Map(JSON.parse(localStorage.getItem(PLACES) ?? '[]'));
  } catch {
    return new Map();
  }
})();
let savingPlaces: ReturnType<typeof setTimeout> | undefined;
function keepPlace(key: string, place: Place | null) {
  if (place) places.set(key, place);
  else if (!places.delete(key)) return;
  // The newest 50, written once scrolling settles.
  while (places.size > 50) places.delete(places.keys().next().value!);
  clearTimeout(savingPlaces);
  savingPlaces = setTimeout(() => {
    try {
      localStorage.setItem(PLACES, JSON.stringify([...places]));
    } catch {}
  }, 300);
}

/** An element that reads the phone composer's height says so as it mounts (MobileOverlay.tsx gives it the height). */
const overlayRoom = (el: HTMLElement | null) => {
  el?.dispatchEvent(new Event('ah:overlay-room', { bubbles: true }));
};

/** A scroll counts as yours this long after a wheel, a key or a finger (a flick's momentum included). */
const INTENT_MS = 1500;
/** Room for the line that opened something, over it, and for the fade under it. */
const OPENED_PX = { over: 56, under: 16 };
/** The feed lets your scroll up run this long after it last moved before it follows the end again. */
const LEAVING_MS = 200;
/** Latest's way down to the end. */
const GLIDE_MS = 350;

/** A question counts as seen once this much of it is in the room (the app's 24 pt). */
const ASK_SEEN = 24;
/** Taller than the room less this, a question is shown from its top (8 px under the bar), not its last button. */
const ASK_SLACK = 48;

/** Hover-only copy action below a message. The row is always laid out (see
 *  gui.css: visibility, not display), so appearing never shifts the feed. */
function MsgCopy({ text, bare = false }: { text: string; bare?: boolean }) {
  const [copied, setCopied] = useBriefly<true>(1200);
  if (!text) return null;
  const button = (
      <button
        className="msg-copy"
        onClick={() => {
          void copyText(text).then((ok) => {
            if (ok) setCopied(true);
            else showNotice('Copy failed', 'Select the text and copy it yourself.');
          });
        }}
        aria-label={copied ? 'Copied' : 'Copy message'}
        title={copied ? 'Copied' : 'Copy message'}
      >
        <Icon name={copied ? 'check' : 'copy'} size={13} />
      </button>
  );
  return bare ? button : <div className="msg-actions">{button}</div>;
}

/** The ··· under a message: its menu (SES-04). Laid out always, shown on hover, focus or touch, as Copy is. */
const MsgMore = forwardRef<HTMLButtonElement, { onOpen: () => void }>(function MsgMore({ onOpen }, ref) {
  return (
    <button ref={ref} className="msg-copy msg-more" aria-label="More for this message" title="More" aria-haspopup="menu" onClick={onOpen}>
      <Icon name="more" size={13} />
    </button>
  );
});

/** How the last press on a message began: a finger's tap opens its menu, as the app's does; a mouse's click doesn't. */
let lastPointer = '';
/** What a press on a message's words may be instead: a link, a control, a code block, a picture. */
const NOT_THE_MESSAGE = 'a, button, input, textarea, select, summary, pre, code, img, video, audio, [role=button], [role=menuitem], .tool-row, .ask-panel';

/** A message's menu by a right click (unless words are selected: that's the browser's) or a finger's tap. */
function menuPress(open: () => void) {
  const selected = () => !!window.getSelection()?.toString().trim();
  return {
    onPointerDown: (e: React.PointerEvent) => void (lastPointer = e.pointerType),
    onContextMenu: (e: React.MouseEvent) => {
      if (selected() || (e.target as Element).closest(NOT_THE_MESSAGE)) return;
      e.preventDefault();
      open();
    },
    onClick: (e: React.MouseEvent) => {
      // A quote's tap goes to where it's from.
      if (lastPointer !== 'touch' || selected() || (e.target as Element).closest(`${NOT_THE_MESSAGE}, .quote-goes`)) return;
      open();
    },
  };
}

/** "12s", "3m 4s": how long a turn took, the app's way. */
const took = (ms: number) => {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
};

type BlockProps = { block: Block; results: Record<string, ToolResult>; agent: string | null; snap?: SnapshotInfo; onRestore?: (snap: SnapshotInfo) => void; freshAfter: number; onMenu?: (block: Block, anchor: HTMLElement | null) => void; tookMs?: number; endedAt?: number; /** What its turn did before a notice among it (compacted), and whether it began before what's loaded. */ before?: Item[]; cut?: boolean; landed?: boolean; /** The last thing said in a turn that's still going. */ newest?: boolean; since?: number; asks?: string };

/** A block draws again only when it, its calls' results or its snapshot changed: not on every state tick,
 *  which re-rendered every visible message, tool row and copy button each 1.5s. The snapshot list is
 *  polled into new objects, so it compares by value. */
const BlockView = memo(BlockViewImpl, (a: BlockProps, b: BlockProps) =>
  a.block === b.block && a.onMenu === b.onMenu && a.tookMs === b.tookMs && a.endedAt === b.endedAt && a.cut === b.cut && sameList(a.before ?? [], b.before ?? []) && a.landed === b.landed && a.newest === b.newest && a.since === b.since && a.asks === b.asks && (a.block.kind !== 'agent' || a.block.items.every((item) => sameResults(item, a.results, b.results))) && a.agent === b.agent && a.freshAfter === b.freshAfter && a.onRestore === b.onRestore && (a.snap === b.snap || JSON.stringify(a.snap ?? null) === JSON.stringify(b.snap ?? null)));

function BlockViewImpl({ block, results, agent, snap, onRestore, freshAfter, onMenu, tookMs, endedAt, before, cut, landed, newest, since, asks }: BlockProps) {
  // data-seq is the search jump target (issue #9): the block key starts with
  // the seq of its first entry.
  const seq = parseInt(block.key, 10);
  const more = useRef<HTMLButtonElement>(null);
  const openMenu = () => onMenu?.(block, more.current);
  if (block.kind === 'notice')
    return (
      <div data-seq={seq} style={{ display: 'contents' }}>
        <PartView part={block.part} />
      </div>
    );
  if (block.kind === 'from') return block.from.by ? <AhView block={block} seq={seq} /> : <FromView block={block} seq={seq} />;
  if (block.kind === 'user') {
    return (
      <div className={`msg user ${landed ? 'landed' : ''}`} data-seq={seq} tabIndex={-1} {...menuPress(openMenu)}>
        <div className="bubble">
          <UserParts parts={block.parts} mine />
        </div>
        <div className="msg-meta">
          {snap && (
            <button className="msg-snap" title="Restore the files to how they were before this turn (a safety snapshot is taken first)" onClick={() => onRestore?.(snap)}>
              <Icon name="history" size={12} /> Restore
            </button>
          )}
          <MsgCopy text={blockText(block)} bare />
          {onMenu && <MsgMore ref={more} onOpen={openMenu} />}
          <span className="msg-time">{time(block.at)}</span>
        </div>
      </div>
    );
  }
  const groups = grouped(block.items);
  return (
    <div className={`msg agent${groups[0] && 'steps' in groups[0] ? ' steps-first' : ''}`} data-seq={seq} tabIndex={-1} {...menuPress(openMenu)}>
      <span className="chip sm" style={{ '--agent': look(agent).color } as React.CSSProperties}>
        <AgentLogo id={agent} size={18} />
      </span>
      <div className="turn">
        {groups.map((group, i) => (
          <div key={group.key} data-seq={parseInt(group.key, 10)} className={['steps' in group ? 'steps' : '', parseInt(group.key, 10) > freshAfter ? 'fresh' : ''].join(' ').trim() || undefined}><GroupView group={group} results={results} newest={newest && i === groups.length - 1} since={i === groups.length - 1 ? since : undefined} asks={i === groups.length - 1 ? asks : undefined} /></div>
        ))}
        <Foot block={block} results={results} tookMs={tookMs} endedAt={endedAt} before={before} cut={cut}>
          <MsgCopy text={blockText(block)} bare />
          {onMenu && <MsgMore ref={more} onOpen={openMenu} />}
        </Foot>
      </div>
    </div>
  );
}

/** Under the last of a turn that ended: when, and what it edited, with the message's actions on the same line (a message
 *  without that line shows them in the gap under it). How long it took is in the message's menu. */
function Foot({ block, results, tookMs, endedAt, before, cut = false, children }: Pick<BlockProps, 'results' | 'tookMs' | 'endedAt' | 'before' | 'cut'> & { block: Extract<Block, { kind: 'agent' }>; children: ReactNode }) {
  const { displayPath } = useGui();
  const [open, setOpen] = useState(false);
  const ended = endedAt !== undefined;
  const files = useMemo(() => (ended ? turnEdits([...(before ?? []), ...block.items], results, editKind, displayPath, !cut) : []), [ended, block, before, cut, results, displayPath]);
  return (
    <>
      <div className={`msg-foot${ended ? ' turn-footer' : ''}`} role={ended ? 'group' : undefined} aria-label={ended ? tookMs === undefined ? `The agent finished at ${time(endedAt)}` : `The agent took ${took(tookMs)}, finished at ${time(endedAt)}` : undefined}>
        {ended && <span className="turn-at" aria-hidden title={tookMs === undefined ? undefined : `Took ${took(tookMs)}`}>{time(endedAt)}</span>}
        {files.length > 0 && <ChangesButton files={files} cut={cut} open={open} onOpen={() => setOpen(!open)} />}
        <span className="msg-actions">{children}</span>
      </div>
      {open && files.length > 0 && <TurnChanges files={files} />}
    </>
  );
}

/**
 * A message ah typed for another session or for the host (server/envelope.ts): drawn as that
 * session's, on the left, under its agent and its name (a chip that opens it), never as your
 * bubble. The host's events about a session ("finished its turn") start folded to their first
 * line: a Chief gets one each time a worker stops.
 */
function FromView({ block, seq }: { block: Extract<Block, { kind: 'from' }>; seq: number }) {
  const gui = useContext(GuiContext);
  const { from } = block;
  const [open, setOpen] = useState(from.kind !== 'event');
  const text = blockText(block);
  const live = gui.sessions?.lookup.get(from.session);
  const name = live?.title || from.title || from.session;
  const unknown = isUnknown(from);
  const outside = isOutsideAgent(from);
  const what = fromWhat(from);
  const peek = fromPeek(from, text);
  return (
    <div className={`msg from ${from.kind}${outside ? ' outside' : ''}`} data-seq={seq} tabIndex={-1}>
      <span className="chip sm" style={{ '--agent': look(from.agent ?? null).color } as React.CSSProperties}>
        {unknown ? (from.avatar || from.icon ? <ClaimedAvatar from={from} base={gui.hostBase} /> : <Icon name="terminal" size={14} />) : <AgentLogo id={from.agent ?? null} size={18} />}
      </span>
      <div className={`from-card${outside ? ' outside' : ''}`}>
        <div className="from-head">
          {outside ? <span className="from-claimed-label">{(from.avatar || from.icon) && <span className="from-icon"><ClaimedAvatar from={from} base={gui.hostBase} size={18} /></span>}<OutsideName from={from} base={gui.hostBase}><b className="from-claims">{from.claims}</b></OutsideName><span className="from-unverified">outside agent</span></span> : unknown && from.claims ? <span className="from-claimed-label" title="Sent without a session: from the command line, or with an API token">{(from.avatar || from.icon) && <span className="from-icon"><ClaimedAvatar from={from} base={gui.hostBase} size={18} /></span>}<b className="from-claims">{from.claims}</b><span className="from-unverified">name not verified</span></span> : unknown ? <span className="from-label" title="Sent without a session: from the command line, or with an API token">{SENDER_UNKNOWN}</span> : <a
            className="mention-chip session-chip"
            href={`#${encodeURIComponent(from.session)}`}
            title={`Open session ${name} (${from.session})`}
            onClick={(e) => {
              if (!gui.sessions || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              gui.sessions.open(from.session);
            }}
          >
            <span>{(live?.role ?? from.role) === 'chief' ? '♛ ' : '#'}{name}</span>
          </a>}
          <span className="from-what">{what}</span>
          <span className="msg-time">{time(block.at)}</span>
          <button className="from-toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={open ? 'Fold' : 'Show all of it'} title={open ? 'Fold' : 'Show all of it'}>
            <Icon name={open ? 'chevron-up' : 'chevron-down'} size={12} />
          </button>
        </div>
        {open ? (
          <div className="from-body">
            <UserParts parts={block.parts} />
          </div>
        ) : (
          <button className="from-peek" dir="auto" aria-label={outside ? `${from.claims}, outside agent: ${peek}` : unknown && from.claims ? `${from.claims}, name not verified: ${peek}` : undefined} onClick={() => setOpen(true)}>{peek}</button>
        )}
        {open && <MsgCopy text={text} />}
      </div>
    </div>
  );
}

/**
 * What ah says itself (`from.by`, server/envelope.ts), under its own mark. About a question, the
 * question stands under the head as it was asked, and under your answer's what you said: the head is
 * a control only when there's more, the rest of a long question or, for one that expired or was
 * closed, ah's words. What isn't about one (a note that it was interrupted) is a line that unfolds.
 */
function AhView({ block, seq }: { block: Extract<Block, { kind: 'from' }>; seq?: number }) {
  const [open, setOpen] = useState(false);
  const { from } = block;
  const text = blockText(block);
  const answer = from.kind === 'answer';
  const question = from.question;
  const asked = useRef<HTMLParagraphElement>(null);
  // A question of more than five lines, at the width it has now, is cut to four: a tap never brings just one.
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = asked.current;
    if (!el) return;
    const measure = () => setCut(el.scrollHeight > parseFloat(getComputedStyle(el).lineHeight) * 5.5);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [question]);
  const more = !answer || cut;
  const toggle = `${open ? 'Fold' : 'Show all of'} ${answer ? 'the question' : 'it'}`;
  const head = (
    <>
      <span className="ah-mark"><AhMark size={16} /></span>
      <span className="from-label">{ahLabel(from)}</span>
      {!question && !answer && <span className="from-what" dir="auto">{fromPeek(from, text)}</span>}
      <span className="msg-time">{time(block.at)}</span>
      {more && <Icon name={open ? 'chevron-up' : 'chevron-down'} size={12} />}
    </>
  );
  return (
    <div className={`msg from ah ${from.kind}`} data-seq={seq} tabIndex={-1}>
      <div className={answer ? 'from-card' : 'from-line'}>
        {more ? (
          <button className={`from-head ${open ? 'open' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} title={toggle}>{head}</button>
        ) : (
          <div className="from-head">{head}</div>
        )}
        {question && <p ref={asked} className={`from-question ${cut && !open ? 'cut' : ''}`} dir="auto">{question}</p>}
        {(answer || open) && (
          <div className="from-body">
            <UserParts parts={block.parts} />
          </div>
        )}
      </div>
      <div className="msg-foot">
        <span className="msg-actions"><MsgCopy text={text} bare /></span>
      </div>
    </div>
  );
}

/** What kind of work the line says (the app's ActivityKind, from the words when there's no tool): a command, files, or anything. */
function activity(detail: string | null): 'command' | 'files' | 'generic' {
  const d = (detail ?? '').toLowerCase();
  if (/bash|shell|running|exec|command|test|build/.test(d) || d.trim().startsWith('$')) return 'command';
  if (/edit|write|read|grep|glob|search|find|diff|patch|file/.test(d)) return 'files';
  return 'generic';
}

/**
 * "Working · 1:12 · Editing src/x.ts": how long this turn has run, by the host's clock, and what it's
 * doing when hooks say. Its turn over and agents it started still at it, that: a message goes in now.
 */
function Working({ turn, detail }: { turn: Extract<Turn, { kind: 'working' | 'background' }>; detail: string | null }) {
  const running = turn.kind === 'working';
  return (
    // Not a live region: its clock would be read out every second (GuiSurface's status says it once).
    <div className={`working ${turn.kind}`}>
      <span className={`activity ${running ? activity(detail) : 'generic'}`} aria-hidden>
        <i />
        <i />
        <i />
      </span>
      <span className="working-label">{running ? <>Working · <WorkingTime since={turn.since / 1000} /></> : `Working in the background · ${turn.agents} subagent${turn.agents === 1 ? '' : 's'}`}</span>
      {/* A heredoc or a chained script is many lines; its first says what it is. */}
      {running && detail && <span className="working-detail mono" title={detail}>{detail.split('\n')[0].trim()}</span>}
      {!running && <span className="working-hint">You can send a message now</span>}
    </div>
  );
}

/** Ways to begin a fresh conversation (the app's three): each writes itself into the box, to change or send. */
const STARTERS: Array<{ icon: string; text: string }> = [
  { icon: 'sparkle', text: 'Explain how this project fits together' },
  { icon: 'check', text: 'Run the tests and fix what fails' },
  { icon: 'search', text: 'Find TODOs worth doing next' },
];

/** A new session: ways to begin, and the project's recent sessions to pick back up instead. */
function Blank({ recent, onResume, onStart }: { recent: HistoryItem[]; onResume: (h: HistoryItem) => void; onStart?: (text: string) => void }) {
  return (
    <div className="gui-blank">
      {onStart && (
        <ul className="gui-starters" aria-label="Ways to start">
          {STARTERS.map((s) => (
            <li key={s.text}>
              <button className="gui-starter" onClick={() => onStart(s.text)}>
                <Icon name={s.icon} size={15} />
                <span>{s.text}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {/* Under a pointer, one row that opens the search, which has them all; a finger gets the latest to tap. */}
      {recent.length > 0 && (
        <button className="empty-search" title={shortcutTitle('Find a past session and pick it up', 'switcher')} onClick={() => runCommand('switcher')}>
          <Icon name="history" size={16} />
          <span>Recent sessions</span>
        </button>
      )}
      {recent.length > 0 && (
        <ul className="empty-recent" data-rove="button.empty-recent-row" aria-label="Pick up where you left off">
          {recent.map((h) => (
            <li key={h.ref}>
              <button className="empty-recent-row" onClick={() => onResume(h)} title={`Resume ${h.title}`}>
                <span className="chip sm" style={{ '--agent': look(h.harness).color } as React.CSSProperties}>
                  <AgentLogo id={h.harness} size={13} />
                </span>
                <span className="grow">{h.title}</span>
                <span className="when">{age(h.at) === 'now' ? 'just now' : age(h.at)}</span>
                <span className="resume-word">Resume</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const GuiSurface = forwardRef<SurfaceHandle, SurfaceProps>(function GuiSurface({ w, client, hidden, onAnswer, onReply, onUseTerminal, refresh, recent, onResume, snippetRun, onOpenSubagent, hostSessions, onOpenSession }, ref) {
  const feed = useFeed(client, w.uid);
  const { state, loadOlder, older, olderFrom } = feed;
  const turn = useTurn(w, w.uid);
  // Its clock never goes back: the send's own moment, then the host's word for it, can be a second apart.
  const stepsHidden = useStepsHidden();
  const began = useRef(0);
  if (turn.kind === 'working') began.current = Math.abs(began.current - turn.since) < 5000 ? Math.min(began.current, turn.since) : turn.since;
  const [snaps, setSnaps] = useState<SnapshotInfo[]>([]);
  const works = useWorks(w);
  const turnsKept = works(SESSION_THERE);
  useEffect(() => {
    // A pane out of view (a parked split, another workspace) doesn't poll; it loads when shown.
    if (hidden || !turnsKept) return;
    let stopped = false;
    const load = () =>
      client
        .snapshots(w.uid)
        .then((r) => {
          // The same list keeps the old array, so an unchanged poll doesn't re-render the transcript.
          if (!stopped) setSnaps((prev) => (JSON.stringify(prev) === JSON.stringify(r.snapshots) ? prev : r.snapshots));
        })
        .catch(() => {});
    load();
    const stop = every(5000, load);
    return () => {
      stopped = true;
      stop();
    };
  }, [client, w.uid, hidden, turnsKept]);

  const restoreSnapNow = async (snap: SnapshotInfo) => {
    const ok = await askConfirm({
      title: `Restore to before turn ${snap.turn}?`,
      body: 'Files return to how they were before this turn. A safety snapshot of the current state is taken first, so this can itself be undone.',
      confirm: 'Restore',
      danger: true,
    });
    if (!ok) return;
    try {
      try {
        await client.restoreSnapshot(w.uid, snap.turn);
      } catch (e) {
        if (!/agent is working/i.test((e as Error).message)) throw e;
        const stop = await askConfirm({
          title: 'The agent is working',
          body: 'Stop the current turn and restore now?',
          confirm: 'Stop and restore',
          danger: true,
        });
        if (!stop) return;
        await client.restoreSnapshot(w.uid, snap.turn, true);
      }
      refresh();
    } catch (e) {
      showError(e, "Couldn't restore");
    }
  };
  // One function for the feed's life, always running the latest restore: memoized blocks keep it.
  const restoreRef = useRef(restoreSnapNow);
  restoreRef.current = restoreSnapNow;
  const restoreSnap = useCallback((snap: SnapshotInfo) => restoreRef.current(snap), []);
  // A message's menu (SES-04, the app's MessageActions): one open at a time, against its ··· button.
  const [menu, setMenu] = useState<{ block: Block; anchor: HTMLElement | null } | null>(null);
  const menuAnchor = useRef<HTMLElement | null>(null);
  // Words selected in a reply: a Quote pill under them (the app's Quote in Reply on a selection).
  const [pill, setPill] = useState<{ x: number; y: number; text: string } | null>(null);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        const sel = window.getSelection();
        // Safari lets go of the words as the keyboard comes to the pill: it stays until the keyboard leaves it.
        if (document.activeElement?.closest('.gui-sel-pills')) return;
        const text = sel && !sel.isCollapsed ? sel.toString().trim() : '';
        const node = sel?.anchorNode;
        const el = node instanceof Element ? node : node?.parentElement;
        if (!text || !el?.closest('.gui-feed .msg.agent, .gui-feed .msg.from') || !scroller.current?.contains(el)) return setPill(null);
        const r = sel!.getRangeAt(0).getBoundingClientRect();
        setPill({ x: Math.min(innerWidth - 60, Math.max(60, r.left + r.width / 2)), y: Math.min(innerHeight - 48, r.bottom + 8), text });
      }, 150);
    };
    document.addEventListener('selectionchange', look);
    return () => {
      clearTimeout(t);
      document.removeEventListener('selectionchange', look);
    };
  }, []);
  const openMenu = useCallback((block: Block, anchor: HTMLElement | null) => {
    menuAnchor.current?.setAttribute('aria-expanded', 'false');
    menuAnchor.current = anchor;
    anchor?.setAttribute('aria-expanded', 'true');
    haptic('rigid');
    setMenu({ block, anchor });
  }, []);
  // A new message makes one new block: the others stay the same objects, which BlockView skips.
  const [projectBlocks] = useState(projector);
  const blocks = useMemo(() => projectBlocks(state.entries), [state.entries]);
  const { open: asks, over: asksOver } = useAsked(w);
  // What you sent from here, drawn as your bubble until the transcript has it (or a
  // while passes, for input the agent never records). Queued ones live in the tray.
  const outbox = useOutbox(w.uid);
  const delivering = w.delivering;
  const sends = useMemo(() => outbox.filter((o) => o.state !== 'queued'), [outbox]);
  // What was already there when the conversation opened draws still, what was on its way in too; what arrives after rises in.
  const freshAfter = useRef<number | null>(null);
  const stood = useRef<Array<string | undefined>>([]);
  if (freshAfter.current === null && state.entries.length) {
    freshAfter.current = state.entries.reduce((m, e) => Math.max(m, e.seq), 0);
    stood.current = [delivering?.id, ...sends.map((o) => o.id)];
  }
  // Once the conversation is here to say whether it has it.
  const loaded = state.status === 'live';
  useLayoutEffect(() => {
    if (delivering && loaded) adopt(w.uid, delivering, blocks.slice(-12).filter((b) => b.kind === 'user').map((b) => ({ at: b.at, text: blockText(b) })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [w.uid, delivering?.id, loaded]);
  // The bubble goes in the very drawing the host's copy comes in, whether or not the host has answered the send
  // yet: until it had, both stood there, and the words above went up by a message and came back.
  const answered = useRef(new Map<string, string>());
  const from = useRef(new Map<string, number>());
  for (const o of sends) if (!from.current.has(o.id)) from.current.set(o.id, loaded ? parseInt(blocks.at(-1)?.key ?? '-1', 10) : Infinity);
  const here = useMemo(() => new Set(arrived(sends, blocks.filter((b) => b.kind === 'user').map((b) => ({ key: b.key, at: b.at, text: blockText(b) })), answered.current, from.current)), [sends, blocks]);
  const outgoing = useMemo(() => (here.size ? sends.filter((o) => !here.has(o.id)) : sends), [sends, here]);
  // Those that couldn't go stand after them. One that's back in the box says so there (Composer.tsx).
  const keptNow = useSyncExternalStore(onWords, wordsVersion);
  const failed = useMemo(() => failedSends(client.base, w.uid).filter((f) => !f.boxed), [keptNow, client.base, w.uid]);
  // Those copies come up from the bubble's dimness (SES-10), marked from the first moment they're drawn.
  const landedAt = useRef(new Map<string, number>());
  for (const [key, id] of answered.current) if (here.has(id) && !landedAt.current.has(key)) landedAt.current.set(key, Date.now());
  useEffect(() => {
    const sent = sends.filter((o) => o.state === 'sent');
    if (!sent.length) return;
    // Never one the host still looks for, nor while the tray has rows to load: it ends in the
    // conversation, or there (QueueTray takes its bubble away as it draws its row).
    const late = (o: Outgoing) => Date.now() - o.at > 30_000 && !isDelivering(o, delivering) && !w.queued && !w.unsent;
    const done = sent.filter((o) => late(o) || here.has(o.id));
    removeOutgoing(done.map((o) => o.id));
    const t = setTimeout(() => removeOutgoing(sent.filter(late).map((o) => o.id)), 30_000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [here, sends, delivering?.id, !w.queued && !w.unsent]);
  // Each of your messages' snapshot, found once per change of either, not per block per render.
  // Snapshot numbers include safety captures and start when ah first runs the session, so a
  // visible-page ordinal is not a turn id.
  const snapFor = useMemo(() => {
    const out = new Map<Block, SnapshotInfo>();
    const turns = snaps.filter((s) => s.kind === 'turn');
    if (!turns.length) return out;
    for (const b of blocks) {
      if (b.kind !== 'user' || !b.at) continue;
      const prompt = b.parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n').replace(/\s+/g, ' ').trim().slice(0, 120);
      const snap = turns.filter((s) => Math.abs(s.createdAt * 1000 - b.at) < 15_000 && (!s.promptExcerpt || s.promptExcerpt === prompt)).sort((a, c) => Math.abs(a.createdAt * 1000 - b.at) - Math.abs(c.createdAt * 1000 - b.at))[0];
      if (snap) out.set(b, snap);
    }
    return out;
  }, [blocks, snaps]);
  // Each turn that ended: its last block, how long since your message, and when it finished.
  // The last one's stays as your next message goes in under it: working from the moment you send, its
  // turn looked unfinished again until the message was in the conversation, and the line went and came
  // back, moving the message up and down.
  const over = useRef<string | undefined>(undefined);
  const turnEnds = useMemo(() => {
    const at = new Map(state.entries.map((e) => [e.seq, e.at]));
    const out = new Map<Block, { tookMs?: number; endedAt: number; before: Item[]; cut?: boolean }>();
    let asked: number | undefined;
    let before: Item[] = [];
    blocks.forEach((b, i) => {
      if (b.kind === 'user' || b.kind === 'from') [asked, before] = [b.at, []];
      if (b.kind !== 'agent' || asked === 0) return;
      // A notice is no one's word: a turn you stopped ends before it, and one that was compacted goes on after it.
      const next = blocks.slice(i + 1).find((x) => x.kind !== 'notice');
      const last = b.items.at(-1);
      if (!next && turn.kind === 'idle') over.current = last?.key;
      const ended = next ? next.kind === 'user' || next.kind === 'from' : turn.kind === 'idle' || (outgoing.length > 0 && !!last && over.current === last.key);
      if (!ended) return void (before = [...before, ...b.items]);
      const endedAt = (last && at.get(parseInt(last.key, 10))) || b.at;
      // Its beginning is further back than what's read: when it ended is known, and its line has its room from the start.
      if (asked === undefined) {
        if (endedAt) out.set(b, { endedAt, before, cut: state.hasOlder });
      } else if (endedAt > asked) out.set(b, { tookMs: endedAt - asked, endedAt, before });
    });
    return out;
  }, [blocks, state.entries, state.hasOlder, turn.kind, outgoing.length > 0]);
  const [shownCount, setShownCount] = useState(FIRST_BLOCKS);
  const shown = useMemo(() => (shownCount >= blocks.length ? blocks : blocks.slice(-shownCount)), [blocks, shownCount]);
  const allShown = shown.length === blocks.length;
  // What became of a question the transcript doesn't tell of (yet): where it happened among what was said.
  const untold = useMemo(() => {
    const told = new Set(asksOver.length ? blocks.flatMap((b) => (b.kind === 'from' && b.from.run ? [b.from.run] : [])) : []);
    return asksOver.filter((o) => !told.has(o.runId));
  }, [asksOver, blocks]);
  /** Those that belong right before `shown[i]`, or after the last. Older than all that's shown, they're of what isn't loaded, or of a conversation before this one. */
  const overAt = (i: number) =>
    untold.flatMap((o) => {
      const next = shown.findIndex((b) => b.at > o.at * 1000);
      if ((next < 0 ? shown.length : next) !== i || i === 0) return [];
      return [<AhView key={`over:${o.runId}`} block={{ kind: 'from', key: `over:${o.runId}`, at: o.at * 1000, parts: [{ type: 'text', text: o.text }], from: o.from }} />];
    });
  useEffect(() => {
    if (allShown) return;
    const t = setTimeout(() => startTransition(() => setShownCount((n) => (n + MORE_BLOCKS >= blocks.length ? Infinity : n + MORE_BLOCKS))), 0);
    return () => clearTimeout(t);
  }, [allShown, shownCount, blocks.length]);
  // The rail lists every message you sent: the server's full list (a reload draws
  // only the newest page, which one long turn can fill), plus what arrived since.
  const [prompts, setPrompts] = useState<FeedPrompt[]>([]);
  useEffect(() => {
    let stopped = false;
    client
      .feedPrompts(w.uid)
      .then((r) => {
        if (!stopped) setPrompts(r.prompts);
      })
      .catch(() => {
        if (!stopped) setPrompts([]);
      });
    return () => {
      stopped = true;
    };
  }, [client, w.uid, state.epoch]);
  const railItems = useMemo<RailItem[]>(() => {
    const bySeq = new Map(prompts.map((p) => [p.seq, p.text]));
    for (const b of blocks) if (b.kind === 'user') bySeq.set(parseInt(b.key, 10), blockText(b));
    const sent = [...bySeq].sort((a, b) => a[0] - b[0]).map(([seq, text]) => ({ key: String(seq), seq, text }));
    return [...sent, ...outgoing.map((o) => ({ key: o.id, text: o.text }))];
  }, [prompts, blocks, outgoing]);
  const blocksRef = useRef(blocks);
  blocksRef.current = blocks;
  const scroller = useRef<HTMLDivElement>(null);
  const scrollerRef = useCallback((el: HTMLDivElement | null) => {
    scroller.current = el;
    overlayRoom(el);
  }, []);
  const placeKey = `${w.host}\t${w.uid}`;
  // Where you were the last time this session was open, if not at its end.
  const [restore] = useState(() => (isLed(w.key) ? null : (places.get(placeKey) ?? null)));
  const stick = useRef(!restore);
  // The message you're reading and how far below the room's top it is: held there while what's
  // above it grows (SES-08). Read whenever the feed scrolls.
  const anchor = useRef<Anchor | null>(null);
  const readAnchor = () => {
    const el = scroller.current;
    if (!el) return;
    const top = room(el).top;
    const msgs = [...el.querySelectorAll<HTMLElement>(MESSAGES)];
    const i = msgs.findIndex((m) => m.getBoundingClientRect().bottom > top + 1);
    if (i < 0) return void (anchor.current = null);
    const at = (e: HTMLElement) => e.getBoundingClientRect().top - top;
    const parts = [...msgs[i].querySelectorAll<HTMLElement>('.turn > [data-seq]')].filter((e) => e.getBoundingClientRect().bottom > top + 1);
    anchor.current = {
      seq: Number(msgs[i].dataset.seq),
      at: at(msgs[i]),
      near: [...parts.slice(0, 3).map((e) => ({ part: `.msg .turn > [data-seq="${e.dataset.seq}"]`, at: at(e) })), ...msgs.slice(i + 1, i + 3).map((e) => ({ part: `.msg[data-seq="${e.dataset.seq}"]`, at: at(e) }))],
      end: feedHeight(el) - el.scrollTop,
    };
  };
  const holdAnchor = () => {
    const el = scroller.current;
    const a = anchor.current;
    if (!el || stick.current || jumping() || glide.current) return;
    // Only questions in sight, no message: they stay, and what comes over them goes up.
    if (!a) return void stay(el).hold();
    const top = room(el).top;
    let moved = feedHeight(el) - el.scrollTop - a.end;
    for (const { part, at } of [{ part: `.msg[data-seq="${a.seq}"]`, at: a.at }, ...a.near]) {
      const found = el.querySelector<HTMLElement>(`.gui-feed > ${part}`);
      if (!found) continue;
      moved = found.getBoundingClientRect().top - top - at;
      break;
    }
    if (Math.abs(moved) >= 1) el.scrollTop += moved;
    a.end = feedHeight(el) - el.scrollTop;
  };
  // When you last scrolled it yourself: only that takes the feed off its end (SES-08).
  const intent = useRef(-Infinity);
  const touching = useRef(false);
  // A wheel's scroll up is smooth: its first frames are still by the end, where output arriving
  // used to put the feed back on it and end the scroll. While you move up, the end waits.
  const lastTop = useRef(0);
  const leaving = useRef(-Infinity);
  const later = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Latest's way down, a frame at a time. Not the browser's smooth scroll: while one runs it drops
  // your wheel, so a scroll up before it was quite there was lost.
  const glide = useRef(0);
  const stopGlide = () => {
    cancelAnimationFrame(glide.current);
    glide.current = 0;
  };
  /** Down to `to`, asked for in every frame: it may move meanwhile, and be nowhere (null) any more. */
  const glideTo = (el: HTMLElement, to: () => number | null) => {
    stopGlide();
    const from = el.scrollTop;
    const began = performance.now();
    const step = () => {
      const left = 1 - Math.min(1, (performance.now() - began) / GLIDE_MS);
      const end = to();
      if (end !== null) el.scrollTo({ top: end - (end - from) * left ** 3, behavior: 'instant' });
      glide.current = left && end !== null ? requestAnimationFrame(step) : 0;
    };
    glide.current = requestAnimationFrame(step);
  };
  useEffect(
    () => () => {
      clearTimeout(later.current);
      stopGlide();
    },
    [],
  );
  const noteMove = (el: HTMLElement) => {
    const top = el.scrollTop;
    const yours = touching.current || performance.now() - intent.current < INTENT_MS;
    // On the end it was the feed that got shorter, not you.
    if (yours && top < lastTop.current - 1 && toFeedEnd(el) > 1) leaving.current = performance.now();
    lastTop.current = top;
  };
  const stays = useRef<Stay | null>(null);
  const stay = (el: HTMLElement) => (stays.current?.box === el ? stays.current : (stays.current = new Stay(el, '.approval, .asks-you:not(:has(~ .approval))')));
  /** Onto the end, while the feed follows it and you aren't on your way up. */
  const followEnd = () => {
    const el = scroller.current;
    // On its way there already, to wherever the end is by then.
    if (!el || !stick.current || glide.current) return;
    // A request on show stays where it is, and what comes over it goes up.
    if ((atAsk.current || (atCard.current && !approval.current)) && stay(el).hold()) return;
    noteMove(el);
    clearTimeout(later.current);
    if (performance.now() - leaving.current < LEAVING_MS) {
      later.current = setTimeout(followEnd, LEAVING_MS);
      return;
    }
    el.scrollTop = feedHeight(el) - el.clientHeight;
    lastTop.current = el.scrollTop;
  };
  // When the rail last sent you to a message. Its smooth scroll is yours and owns the feed while it
  // runs: its first frames are still at the end, and the feed following the end again (or holding a
  // place read mid-way) would pull it back there at the next render or resize.
  const jumped = useRef(-Infinity);
  const jumping = () => performance.now() - jumped.current < INTENT_MS;
  // Output that arrived while you read above: Latest says so (the app's "new output").
  const [unseen, setUnseen] = useState(false);
  const lastBlock = useRef<Block | undefined>(undefined);
  const [away, setAway] = useState(false);
  // A question waiting below while you read above: the one button takes you to it instead (SES-02).
  const approval = useRef<HTMLDivElement>(null);
  const [askAway, setAskAway] = useState(false);
  // The same for what the session asks you itself (AskedHere.tsx).
  const atCard = useRef(false);
  // Shown from its beginning, though that's near enough the end to count as it: until you scroll, or it goes.
  const fromTop = useRef(false);
  const cardBelow = useRef<HTMLElement | null>(null);
  const [cardAway, setCardAway] = useState(false);
  // The request was on show: answering it, or part of it, leaves you at the end of the conversation.
  const atAsk = useRef(false);
  // A message that couldn't go is out of sight while you read further up: the box has a line for it then (Composer.tsx).
  const keptAside = useRef(false);
  const tellKept = (aside: boolean) => {
    if (aside === keptAside.current) return;
    keptAside.current = aside;
    window.dispatchEvent(new CustomEvent<KeptAside>('ah:kept-aside', { detail: { uid: w.uid, aside } }));
  };
  const measureAsk = () => {
    const el = scroller.current;
    const ask = approval.current;
    const kept = el && [...el.querySelectorAll<HTMLElement>('.not-sent-acts')].at(-1)?.getBoundingClientRect();
    tellKept(!!kept && (kept.bottom > room(el).bottom + KEPT_LINE || kept.top < room(el).top));
    // The first question of its own that's further down than you see.
    const cards = el ? [...el.querySelectorAll<HTMLElement>('.asks-you:not([data-late])')].map((e) => ({ e, r: e.getBoundingClientRect() })) : [];
    if (el) {
      const { top, bottom } = room(el);
      atCard.current = cards.some(({ r }) => Math.min(r.bottom, bottom) - Math.max(r.top, top) >= ASK_SEEN);
      cardBelow.current = cards.find(({ r }) => bottom - r.top < ASK_SEEN)?.e ?? null;
      setCardAway(!!cardBelow.current);
    }
    if (!el || !ask) return setAskAway(false);
    const r = room(el);
    const a = ask.getBoundingClientRect();
    atAsk.current = Math.min(a.bottom, r.bottom) - Math.max(a.top, r.top) >= ASK_SEEN;
    setAskAway(!atAsk.current);
  };
  const prevHeight = useRef(0);
  const prevFirst = useRef<number | undefined>(undefined);
  const prevOut = useRef(0);

  const arrive = (block: HTMLElement, byKey: boolean) => {
    const el = scroller.current;
    if (!el) return;
    stopGlide();
    unfold(block);
    stick.current = false;
    jumpSeq.current = null;
    jumped.current = performance.now();
    el.scrollTo({ top: el.scrollTop + block.getBoundingClientRect().top - room(el).top - 12, behavior: calm() ? 'instant' : 'smooth' });
    markJump(block, true);
    if (byKey) block.closest<HTMLElement>('.msg')?.focus({ preventScroll: true });
  };
  const { go: goToQuote, drop: dropQuote } = useQuoteGo({ scroller, feed, allShown, showAll: () => setShownCount(Infinity), arrive });
  const showKept = useRef<(byKey: boolean) => void>(undefined);
  showKept.current = (byKey) => {
    const first = scroller.current?.querySelector<HTMLElement>('.not-sent');
    if (first) arrive(first, byKey);
  };
  useEffect(() => {
    const on = (e: Event) => {
      const { uid, byKey } = (e as CustomEvent<{ uid: string; byKey: boolean }>).detail;
      if (uid === w.uid) showKept.current?.(byKey);
    };
    window.addEventListener('ah:kept-show', on);
    const asked = (e: Event) => {
      if ((e as CustomEvent<string>).detail === w.uid && keptAside.current) window.dispatchEvent(new CustomEvent<KeptAside>('ah:kept-aside', { detail: { uid: w.uid, aside: true } }));
    };
    window.addEventListener('ah:kept-ask', asked);
    return () => {
      window.removeEventListener('ah:kept-show', on);
      window.removeEventListener('ah:kept-ask', asked);
      tellKept(false);
    };
  }, [w.uid]);

  function jumpLatest() {
    dropQuote();
    stick.current = true;
    fromTop.current = false;
    // Asked for the end: the smooth scroll there is no scroll of the reader's own, whatever the wheel did just before.
    intent.current = leaving.current = -Infinity;
    setUnseen(false);
    const el = scroller.current;
    if (!el) return;
    // Mobile insets can resize as the writing field loses focus. Land at the
    // current end immediately instead of finishing a smooth scroll at a stale end.
    stopGlide();
    if (el.closest('.mobile-chat') || calm()) return el.scrollTo({ top: feedHeight(el) - el.clientHeight, behavior: 'instant' });
    glideTo(el, () => feedHeight(el) - el.clientHeight);
  }

  /** A wheel with the pointer on Latest or Question, which lie over the feed: scrolls the feed under them. */
  function wheelOver(e: ReactWheelEvent) {
    const el = scroller.current;
    if (!el || e.ctrlKey || !e.deltaY) return;
    stopGlide();
    intent.current = performance.now();
    el.scrollBy({ top: e.deltaY, behavior: 'instant' });
  }

  const askRef = useRef<AskHandle>(null);
  /** To the question: all of it when it fits (the end), its top when it doesn't. A keyboard lands on it with nothing picked. */
  function jumpAsk() {
    const el = scroller.current;
    const ask = approval.current;
    if (!el || !ask) return;
    haptic('threshold');
    const r = room(el);
    const a = ask.getBoundingClientRect();
    if (a.height > r.bottom - r.top - ASK_SLACK) {
      stick.current = false;
      el.scrollTo({ top: el.scrollTop + a.top - r.top - 8, behavior: el.closest('.mobile-chat') ? 'instant' : 'smooth' });
    } else jumpLatest();
    if (matchMedia('(pointer: fine)').matches) askRef.current?.focus({ preventScroll: true });
  }
  /** The same way to a question of its own. */
  function jumpCard() {
    const el = scroller.current;
    const card = cardBelow.current;
    if (!el || !card?.isConnected) return;
    haptic('threshold');
    const r = room(el);
    const { top } = card.getBoundingClientRect();
    if (el.scrollHeight - el.scrollTop - (top - el.getBoundingClientRect().top) > r.bottom - r.top - ASK_SLACK) {
      stick.current = false;
      fromTop.current = true;
      el.scrollTo({ top: el.scrollTop + top - r.top - 8, behavior: el.closest('.mobile-chat') ? 'instant' : 'smooth' });
    } else jumpLatest();
    if (matchMedia('(pointer: fine)').matches) card.querySelector<HTMLElement>('.card-title')?.focus({ preventScroll: true });
  }
  // Typing into the agent's input goes through the same path as the terminal.
  useImperativeHandle(ref, () => ({
    insert: (text) => void client.send(w.uid, text, false).catch((e) => showError(e, "Couldn't send")),
    focus: onReply,
    focusAsk: () => askRef.current?.focus() ?? false,
    copyLast: () => {
      const last = [...blocksRef.current].reverse().find((b) => b.kind === 'agent');
      const text = last ? blockText(last) : '';
      if (!text) return showNotice('Nothing to copy', 'The agent has not replied yet.');
      void copyText(text).then((ok) => window.dispatchEvent(new CustomEvent('ah:toast', { detail: ok ? 'Copied the last reply' : "Couldn't copy" })));
    },
    browse: () => {
      const msgs = scroller.current?.querySelectorAll<HTMLElement>('.msg');
      const last = msgs?.[msgs.length - 1];
      if (!last) return false;
      last.focus({ preventScroll: true });
      last.scrollIntoView({ block: 'nearest' });
      return true;
    },
    jumpLatest,
  }));


  // An @file's chip in a message opens it here (web/FilePreview.tsx), and so does a link to
  // a picture, video or sound, streamed when this host streams media.
  // With the machine it was opened on: a session that moves meanwhile doesn't change the file shown.
  const [preview, setPreview] = useState<{ fs: HostApi['fs']; path: string; media: boolean } | null>(null);
  const previewFrom = useRef<HTMLElement | null>(null);
  // Nothing of this ah's own shown for a path on a machine whose files it can't reach.
  const filesThere = works(HOST_FILES);
  const streams = filesThere && (useContext(HostFeaturesContext)(w.host)?.media ?? 0) >= 1;
  // Read Aloud, where the host reads (its `voice` 2): the agent's messages, by its reading subscription.
  const readsAloud = (useContext(HostFeaturesContext)(w.host)?.voice ?? 0) >= 2;
  // The context below changes only when what the transcript draws with it changes. It was new on
  // every state patch (the sessions list, App's callbacks), and every message's markdown drew again.
  // A chip's session, by what it shows: a patch that changed some other field keeps the lookup.
  const sessionsKey = (hostSessions ?? []).map((s) => `${s.uid}\t${s.title || s.name}\t${s.supervision?.role ?? ''}\t${s.status}\t${s.agent ?? ''}`).join('\n');
  const sessionLookup = useMemo(() => {
    const map = new Map<string, SessionChipInfo>();
    for (const s of hostSessions ?? []) {
      map.set(s.uid, { uid: s.uid, title: s.title || s.name, role: s.supervision?.role, status: s.status, agent: s.agent });
    }
    return map;
  }, [sessionsKey]);
  // A pull request's link opens its review, on the host this page is on (it reviews for its peers too).
  const review = useContext(ReviewContext);
  const repoList = useReviewRepoList(!!review);
  const reviewRepos = useReviewRepos(!!review);
  const reviewFeatures = useContext(HostFeaturesContext)(review?.host ?? '');
  const knownPulls = (reviewFeatures?.reviewKnownPulls ?? 0) >= 1;
  const pullStands = (reviewFeatures?.reviewPullStates ?? 0) >= 1;
  // Callbacks reach the latest props through here, so passing new ones doesn't change the context.
  const latest = useRef({ review, onOpenSession });
  latest.current = { review, onOpenSession };
  const reviewHost = review?.host;
  const home = homeRepo(repoList, w.project);
  const pulls = useMemo(
    () =>
      (!reviewRepos || reviewRepos.size) && reviewHost !== undefined
        ? {
            repos: reviewRepos,
            home,
            known: knownPulls,
            stands: pullStands,
            open: (p: { repo: string; number: number }) => {
              const review = latest.current.review;
              if (review) void openPullReview(p, review, w.host === review.host ? w.uid : undefined).catch((e) => showError(e, "Couldn't open its review"));
            },
          }
        : undefined,
    [reviewRepos, home, reviewHost, w.host, w.uid, knownPulls, pullStands],
  );
  // A link to a review here: a chip with its title, opening it.
  const reviewState = review?.state ?? null;
  const reviews = useMemo(
    () => (reviewHost !== undefined ? { origin: location.origin, label: (r: ReviewRef) => reviewLabel(reviewState, r), open: (r: ReviewRef) => latest.current.review?.open(r.stack, r.pr) } : undefined),
    [reviewHost, reviewState],
  );
  const opensSessions = !!onOpenSession && sessionLookup.size > 0;
  const actions = useMemo<GuiActions>(
    () => ({
      reply: (text) => void client.send(w.uid, text, true).catch((e) => showError(e, "Couldn't send")),
      fileUrl: (path) => (filesThere ? client.fs.url(path) : ''),
      hostBase: client.base,
      resolvePath: (p) => (p.startsWith('/') || p.startsWith('~') ? p : `${w.cwd.replace(/\/$/, '')}/${p.replace(/^\.\//, '')}`),
      displayPath: (p) => {
        const root = w.projectPath.replace(/\/$/, '');
        return root && p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p;
      },
      snippetRun,
      goToQuote,
      openSubagent: onOpenSubagent,
      mentions: filesThere ? { fs: client.fs, cwd: w.cwd, open: (path: string) => setPreview({ fs: client.fs, path, media: streams }) } : undefined,
      // A video grows out of what was pressed (SES-12); the preview is a sheet a finger pulls down to put away.
      media: streams ? { url: client.fs.media, open: (path: string, from?: HTMLElement) => ((previewFrom.current = from ?? null), setPreview({ fs: client.fs, path, media: true })) } : undefined,
      ...(opensSessions ? { sessions: { lookup: sessionLookup, open: (uid: string) => latest.current.onOpenSession?.(uid) } } : {}),
      pulls,
      reviews,
    }),
    [client, w.uid, w.cwd, w.projectPath, snippetRun, goToQuote, onOpenSubagent, filesThere, streams, opensSessions, sessionLookup, pulls, reviews],
  );

  // Search jump (issue #9): a result asked for one entry by seq. Page older
  // entries in until it is loaded, then scroll to it and light it, once.
  const jumpSeq = useRef<number | null>(restore?.seq ?? null);
  const jumpTries = useRef(0);
  const jumpFailures = useRef(0);
  // The rail's jumps put your message 12 px under the bar and light it lightly; search results and
  // links to a message light it deeper, in the middle; coming back to a session puts you where you were.
  const jumpKind = useRef<'rail' | 'search' | 'restore'>(restore ? 'restore' : 'search');
  const [jumpVersion, setJumpVersion] = useState(0);
  // A rebuilt projection is a new conversation: start at its end.
  useEffect(() => {
    stick.current = jumpSeq.current === null;
  }, [state.epoch]);

  useEffect(() => {
    const accept = (jump: { host?: string; uid?: string; seq?: number }) => {
      if (jump.host !== w.host || jump.uid !== w.uid || typeof jump.seq !== 'number') return;
      sessionStorage.removeItem('ah.seqJump');
      dropQuote();
      jumpSeq.current = jump.seq; jumpTries.current = jumpFailures.current = 0; jumpKind.current = 'search'; stick.current = false;
      setJumpVersion((n) => n + 1);
    };
    try {
      const raw = sessionStorage.getItem('ah.seqJump');
      if (raw) accept(JSON.parse(raw));
    } catch {}
    const listener = (event: Event) => accept((event as CustomEvent).detail);
    window.addEventListener('ah:search-jump', listener);
    return () => window.removeEventListener('ah:search-jump', listener);
  }, [w.host, w.uid]);
  useEffect(() => {
    const target = jumpSeq.current;
    if (target == null || state.status === 'unavailable') return;
    // Folded tool results and consecutive tool calls share the preceding rendered group.
    const loaded = state.entries.some((e) => e.seq === target);
    const candidates = Array.from(scroller.current?.querySelectorAll<HTMLElement>('[data-seq]') ?? []);
    // Loaded but still waiting to be drawn: draw everything, then look again.
    if (loaded && !allShown) return setShownCount(Infinity);
    const kind = jumpKind.current;
    // A place you come back to is kept by a whole message, as it was read.
    const among = kind === 'restore' ? candidates.filter((c) => c.matches(MESSAGES)) : candidates;
    const el = loaded ? among.filter((el) => Number(el.dataset.seq) <= target).sort((a, b) => Number(b.dataset.seq) - Number(a.dataset.seq))[0] : undefined;
    const box = scroller.current;
    if (el && box) {
      jumpSeq.current = null;
      if (kind === 'search') {
        // What was found may be in a row folded away.
        unfold(el);
        el.scrollIntoView({ block: 'center' });
        markJump(el, true);
      } else {
        box.scrollTop += el.getBoundingClientRect().top - room(box).top - (kind === 'restore' ? (restore?.at ?? 0) : 12);
        if (kind === 'rail') markJump(el);
      }
      readAnchor();
      return;
    }
    // Not loaded yet: the snapshot holds only the newest page, so page older.
    if (state.hasOlder && target < (state.entries[0]?.seq ?? Infinity)) {
      if (older === 'idle' && jumpTries.current < 60) {
        if (state.status !== 'live') return;
        jumpTries.current++;
        loadOlder('jump');
      } else if (older === 'failed' && state.status === 'live' && jumpFailures.current < JUMP_FAILURES) {
        const t = setTimeout(() => {
          jumpFailures.current++;
          loadOlder('jump');
        }, Math.max(0, olderFrom - performance.now()) + 20);
        return () => clearTimeout(t);
      }
    } else if (!state.hasOlder && state.entries.length) {
      jumpSeq.current = null; // older than anything retained; give up quietly
    }
  }, [state.entries, state.hasOlder, state.status, loadOlder, older, olderFrom, jumpVersion, allShown]);

  // Follow new output while you're at the bottom; keep your place when you scrolled up,
  // and when older blocks are prepended (a page from the server, or the backlog drawn in).
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const first = shown[0] ? parseInt(shown[0].key, 10) : undefined;
    // Your own message brings you back down to it; not one sent from another device, or from the queue.
    const yours = outgoing.filter((o) => !o.adopted).length;
    if (yours > prevOut.current) {
      dropQuote();
      stick.current = true;
      intent.current = leaving.current = -Infinity;
    }
    prevOut.current = yours;
    if (stick.current) followEnd();
    else if (anchor.current) holdAnchor();
    else if (prevFirst.current !== undefined && first !== undefined && first < prevFirst.current) el.scrollTop += feedHeight(el) - prevHeight.current;
    // New output while you read above.
    const last = blocks[blocks.length - 1];
    if (!stick.current && lastBlock.current && last !== lastBlock.current) setUnseen(true);
    lastBlock.current = last;
    prevHeight.current = feedHeight(el);
    prevFirst.current = first;
  }, [shown, outgoing.length, failed.length, w.status, turn.kind, hidden]);

  // A message sent a moment ago from the box flies from where its words were to its place (SES-10): two
  // springs, across then up (the app's 0.28 s and 0.36 s), laid over its rise-in.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || calm()) return;
    for (const o of outgoing) {
      const from = flights.get(o.id);
      if (!from) continue;
      flights.delete(o.id);
      if (performance.now() - from.at > 600) continue;
      const bubble = el.querySelector<HTMLElement>(`[data-out="${o.id}"] .bubble`);
      if (!bubble) continue;
      const to = bubble.getBoundingClientRect();
      bubble.parentElement?.classList.add('flown');
      const dx = from.left + 10 - to.left;
      // On a computer the feed ends above the box, and cuts what's under its edge: it comes in from there.
      const dy = Math.min(from.bottom, el.getBoundingClientRect().bottom) - to.bottom;
      bubble.animate([{ translate: `${dx}px 0` }, { translate: '0 0' }], { ...spring({ duration: 0.28, bounce: 0.1 }), composite: 'add' });
      bubble.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], spring({ duration: 0.36, bounce: 0.2 }));
    }
  }, [outgoing]);

  const onScroll = () => {
    const el = scroller.current!;
    noteMove(el);
    const atBottom = toFeedEnd(el) < 80;
    // Off the end only by your own hand: a script's or a focus's scroll leaves the feed following.
    if (touching.current || performance.now() - intent.current < INTENT_MS) fromTop.current = false;
    if (atBottom && !jumping() && !fromTop.current) stick.current = true;
    else if (jumping() || touching.current || performance.now() - intent.current < INTENT_MS) stick.current = false;
    if (atBottom) setUnseen(false);
    setAway(!atBottom);
    measureAsk();
    readAnchor();
    keepPlace(placeKey, stick.current || !anchor.current ? null : { seq: anchor.current.seq, at: anchor.current.at });
    if (gesture.current !== failedIn.current) olderAtTop('scroll');
  };
  // Earlier messages come by themselves as you near the top. One that failed isn't asked for again by the same
  // gesture (a finger's drag with its momentum, a run of the wheel), and the feed keeps a pause besides.
  const gesture = useRef(0);
  const failedIn = useRef(-1);
  // The pages asked for by themselves since the view was last away from the top, or you last did something.
  const atTop = useRef({ gesture: 0, asked: 0 });
  function olderAtTop(by: 'scroll' | 'back') {
    const el = scroller.current;
    if (!el || !allShown || stick.current) return;
    if (el.scrollTop >= OLDER_NEAR || atTop.current.gesture !== gesture.current) atTop.current = { gesture: gesture.current, asked: 0 };
    if (el.scrollTop < OLDER_NEAR && atTop.current.asked < OLDER_FEW && loadOlder(by)) atTop.current.asked++;
  }
  useEffect(() => {
    if (older === 'failed') failedIn.current = gesture.current;
  }, [older, olderFrom]);
  // Still at the top once a page is in (it may have had nothing to show).
  const oldest = state.entries[0]?.seq;
  useEffect(() => olderAtTop('scroll'), [oldest]);
  // Back after a while without a connection, and you're still there: asked for once, without another gesture.
  const wasLive = useRef(false);
  useEffect(() => {
    const live = state.status === 'live';
    if (live && !wasLive.current) olderAtTop('back');
    wasLive.current = live;
  }, [state.status]);

  // Without a connection pressing wouldn't help: it loads by itself once that's back.
  const olderSays = older === 'failed' && state.status !== 'live' ? 'idle' : older;

  const waiting = w.status === 'waiting' && w.ask;
  const askHeld = useRef(false);
  useKeyboardBack(askHeld, !!waiting, () => onReply?.());
  // A request arriving while you're at the end, or at the one before it, comes fully into view: one taller than
  // the room by its top, not its last button.
  const asked = waiting ? (w.askId ?? w.ask!.text) : null;
  useLayoutEffect(() => {
    const el = scroller.current;
    const ask = approval.current;
    if (!asked) atAsk.current = false;
    if (!asked || !(stick.current || atAsk.current) || !el || !ask) return;
    stick.current = true;
    leaving.current = -Infinity;
    followEnd();
    const r = room(el);
    const a = ask.getBoundingClientRect();
    if (a.height <= r.bottom - r.top - ASK_SLACK) return;
    stick.current = false;
    el.scrollTop += a.top - r.top - 8;
  }, [asked]);
  // A question of its own comes into view the same way, and moves nothing you're looking at: not the session's request,
  // nor another question. Then it's below, and the button says so.
  const askIds = asks.map((d) => d.runId).join(' ');
  const askedBefore = useRef<string[]>([]);
  useLayoutEffect(() => {
    const el = scroller.current;
    const now = askIds ? askIds.split(' ') : [];
    const fresh = now.find((id) => !askedBefore.current.includes(id));
    const some = askedBefore.current.length > 0;
    // Without its messages the page can't say yet where they'll stand: they come into view with those.
    if (state.status === 'connecting' && !blocks.length) return;
    const gone = askedBefore.current.some((id) => !now.includes(id));
    askedBefore.current = now;
    if (gone && fromTop.current) {
      fromTop.current = false;
      stick.current = !now.length;
      followEnd();
    }
    if (!fresh || !el) return;
    const at = isLed(w.key);
    arrivedAt(w.key);
    if (asked && !at) return;
    if (!stick.current || (some && atCard.current)) return;
    followEnd();
    const card = el.querySelector<HTMLElement>(`.asks-you[data-asks="${CSS.escape(fresh)}"]`);
    if (!card) return;
    const r = room(el);
    const { top } = card.getBoundingClientRect();
    if (top >= r.top) return;
    stick.current = false;
    fromTop.current = true;
    el.scrollTop += top - r.top - 8;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askIds, state.status === 'connecting' && !blocks.length]);
  useLayoutEffect(measureAsk, [waiting, shown, outgoing.length, failed.length, askIds]);
  // Drawn otherwise, by itself (its command, its title): neither the feed nor its end says so.
  useLayoutEffect(() => {
    const el = scroller.current;
    const held = stick.current ? atAsk.current || (atCard.current && !waiting) : !anchor.current && !jumping();
    if (el && !(held && stay(el).hold())) stay(el).remember();
  });
  // For a screen reader: working, once, as it starts. That it needs you or finished is said for
  // every session alike, this one too (App, announce.ts).
  const said = turn.kind === 'working' ? 'Working' : '';
  // While its last step is the last thing here, that step's line says it works, and for how long: one line, not two.
  const end = shown.at(-1);
  const inStep = turn.kind === 'working' && !stepsHidden && end?.kind === 'agent' && end.items.at(-1)?.kind === 'tools' && !outgoing.length && !failed.length && !overAt(shown.length).length;
  // A question the last reply ends in has its answers under it, until you've said something. Not in a session that's over (Ended.tsx).
  const asksYou = w.id && turn.kind === 'idle' && !waiting && !outgoing.length && !failed.length ? w.uid : undefined;
  const empty = state.status !== 'unavailable' && !blocks.length;
  // A session nothing has been said in yet (its transcript starts with the first message).
  const blank = !!recent && !blocks.length && !asks.length && !outgoing.length && !failed.length && turn.kind === 'idle' && (state.status === 'live' || state.reason === 'no-transcript');

  // Staying at the bottom also holds when the space changes under the feed: the queue
  // tray or a phone keyboard shortens it, and a waiting call opens its diff after render.
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const follow = new ResizeObserver(() => {
      if (stick.current) followEnd();
      else holdAnchor();
      measureAsk();
    });
    follow.observe(el);
    // Border boxes: a phone's growing draft only pads the feed (--mobile-composer-height).
    for (const child of Array.from(el.children)) follow.observe(child, { box: 'border-box' });
    return () => follow.disconnect();
  }, [empty]);
  // A finger swiping a message right quotes it (a reply's block, or your own bubble whole): a quote in the box (SES-05).
  const uidRef = useRef(w.uid);
  uidRef.current = w.uid;
  // To the left, a reply's block reacts: the reactions over it (VIEW-5). A pointer resting on a block
  // shows its Quote and React at its end.
  const reactions = useBlockReactions(scroller, w.uid);
  const openReactions = reactions.openFor;
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    return installSwipeQuote(el, (kind, body, block) => {
      if (kind === 'react') openReactions(block);
      else window.dispatchEvent(new CustomEvent('ah:snippet', { detail: { uid: uidRef.current, kind, body } }));
    });
  }, [openReactions]);
  // A table's folded rows open (gui/ReplyTable.tsx) under what you see: at the end too, the conversation stays where it is.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const opens = () => {
      stopGlide();
      stick.current = false;
      requestAnimationFrame(() => setAway(toFeedEnd(el) >= 80));
    };
    // What a line opened at the foot of the view (TurnChanges.tsx) comes into it, as far as that line can go up and still be read.
    const opened = (e: Event) => {
      const it = e.target as HTMLElement;
      const [r, its] = [room(el), it.getBoundingClientRect()];
      const by = Math.min(its.bottom + OPENED_PX.under - r.bottom, its.top - OPENED_PX.over - r.top);
      if (by < 1) return;
      const to = el.scrollTop + by;
      // Closed again on the way: it ends there.
      if (calm()) el.scrollTo({ top: to, behavior: 'instant' });
      else glideTo(el, () => (it.isConnected ? to : null));
    };
    el.addEventListener('beforematch', opens);
    el.addEventListener('ah:opened', opened);
    return () => {
      el.removeEventListener('beforematch', opens);
      el.removeEventListener('ah:opened', opened);
    };
  }, []);
  // A finger dragging the conversation down into the box puts the keyboard away (the app's interactive
  // dismiss, its keyboardDismissPadding the box's height).
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const move = (e: TouchEvent) => {
      if (!document.documentElement.dataset.keyboard) return;
      const box = document.querySelector('.composer textarea');
      const top = box?.closest('form')?.getBoundingClientRect().top;
      if (box === document.activeElement && top !== undefined && e.touches[0].clientY > top) (box as HTMLElement).blur();
    };
    el.addEventListener('touchmove', move, { passive: true });
    return () => el.removeEventListener('touchmove', move);
  }, []);
  // What counts as your own scrolling: a wheel, keys, a finger (and the momentum after it), the scroll bar.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const mark = () => (intent.current = performance.now());
    let wheeled = -Infinity;
    const turned = () => {
      if (performance.now() - wheeled > GESTURE_MS) gesture.current++;
      wheeled = performance.now();
    };
    const pressed = (e: Event) => {
      if (!(e as KeyboardEvent).repeat) gesture.current++;
    };
    const down = () => {
      gesture.current++;
      stopGlide();
      touching.current = true;
      mark();
    };
    const up = () => {
      touching.current = false;
      mark();
    };
    const opts = { passive: true };
    for (const type of ['wheel', 'keydown'] as const) el.addEventListener(type, stopGlide, opts);
    for (const type of ['wheel', 'keydown', 'pointerdown', 'touchmove'] as const) el.addEventListener(type, mark, opts);
    el.addEventListener('wheel', turned, opts);
    for (const type of ['keydown', 'pointerdown'] as const) el.addEventListener(type, pressed, opts);
    el.addEventListener('touchstart', down, opts);
    el.addEventListener('touchend', up, opts);
    el.addEventListener('touchcancel', up, opts);
    return () => {
      for (const type of ['wheel', 'keydown'] as const) el.removeEventListener(type, stopGlide);
      for (const type of ['wheel', 'keydown', 'pointerdown', 'touchmove'] as const) el.removeEventListener(type, mark);
      el.removeEventListener('wheel', turned);
      for (const type of ['keydown', 'pointerdown'] as const) el.removeEventListener(type, pressed);
      el.removeEventListener('touchstart', down);
      el.removeEventListener('touchend', up);
      el.removeEventListener('touchcancel', up);
    };
  }, [empty]);
  const awaitingCalls = useMemo(() => {
    const open: ToolCall[] = [];
    for (let i = blocks.length - 1; waiting && i >= 0; i--) {
      const b = blocks[i];
      if (b.kind === 'user' || b.kind === 'from') break;
      if (b.kind === 'agent') for (const it of b.items.toReversed()) if (it.kind === 'tools') open.push(...it.calls.filter((c) => !state.results[c.id] || state.results[c.id].running).toReversed());
    }
    return waiting && w.ask ? callsAsked(w.ask, w.detail, open) : NO_CALLS;
  }, [waiting, w.askId, w.ask, w.detail, blocks, state.results]);

  /** Into the box as a chip (snippets.ts), the box taking the keyboard. */
  const chip = (kind: 'quote' | 'reuse', body: string) => window.dispatchEvent(new CustomEvent('ah:snippet', { detail: { uid: w.uid, kind, body } }));
  const quote = (body: string) => chip('quote', body);
  /** A link to the message, as the app copies it: this page, the session, the message (`#<key>?m=<seq>`). */
  const linkTo = (b: Block) => `${location.origin}${location.pathname}#${w.key}?m=${parseInt(b.key, 10)}`;
  const messageMenu = (b: Block): MenuEntry[] => {
    const text = blockText(b);
    const link = linkTo(b);
    const mine = b.kind === 'user';
    const snap = mine ? snapFor.get(b) : undefined;
    // When it was said, and how long its turn took: not on the page, where a time is enough.
    const ended = turnEnds.get(b);
    const when = 'at' in b && b.at ? `${mine ? 'Sent' : 'Said'} at ${time(b.at)}${ended?.tookMs !== undefined ? ` · took ${took(ended.tookMs)}` : ''}` : null;
    const items: MenuEntry[] = when ? [{ section: when, id: 'when', items: [] }] : [];
    if (text) items.push({ id: 'copy', label: 'Copy', icon: <Icon name="copy" size={15} />, onAction: () => void copyText(text).then((ok) => toast(ok ? 'Copied' : "Couldn't copy")) });
    if (text && !mine) items.push({ id: 'quote', label: 'Quote in Reply', icon: <Icon name="quote" size={15} />, onAction: () => quote(text) });
    if (text && b.kind === 'agent' && readsAloud) {
      const id = `${w.uid}:${b.key}`;
      const on = readingId() === id;
      items.push({ id: 'read', label: on ? 'Stop Reading' : 'Read Aloud', icon: <Icon name={on ? 'stop' : 'speaker'} size={15} />, onAction: () => toggleReading({ id, markdown: text, client, title: w.title }) });
    }
    if (mine && (text || (b.kind === 'user' && b.parts.some((p) => p.type === 'media')))) {
      // Beside Edit & Send Again, which stays as it was: this quotes yours, never bare.
      items.push({ id: 'quote', label: 'Quote in Reply', icon: <Icon name="quote" size={15} />, onAction: () => quote(quoteOwn(text)) });
    }
    if (text && mine) {
      items.push({ id: 'edit', label: 'Edit & Send Again', icon: <Icon name="edit" size={15} />, onAction: () => chip('reuse', text) });
      items.push({ id: 'again', label: 'Send Again', icon: <Icon name="recall" size={15} />, onAction: () => window.dispatchEvent(new CustomEvent('ah:send-again', { detail: { uid: w.uid, text } })) });
    }
    items.push({ id: 'link', label: 'Copy Link', icon: <Glyph name="link" size={15} />, onAction: () => void copyText(link).then((ok) => toast(ok ? 'Copied a link to the message' : "Couldn't copy")) });
    if (typeof navigator.share === 'function') items.push({ id: 'share', label: 'Share Link…', icon: <Icon name="share" size={15} />, onAction: () => void navigator.share({ url: link, title: w.title }).catch(() => {}) });
    if (snap) items.push({ separator: true }, { id: 'restore', label: 'Restore Files from Before This…', icon: <Icon name="history" size={15} />, onAction: () => restoreSnap(snap) });
    return items;
  };

  return (
    <GuiContext.Provider value={actions}>
      <AwaitingTool.Provider value={awaitingCalls}>
      <TurnLive.Provider value={turn.kind === 'working' || turn.kind === 'waiting'}>
      <div className={`surface gui ${hidden ? 'hidden' : ''}`}>
        {/* What the session is doing, said once as it changes: there from the start, so it's heard. */}
        <div className="sr-only" role="status">
          {said}
        </div>
        <div className="gui-scroll" data-overlay-room="scroll-padding-bottom 24" ref={scrollerRef} onScroll={onScroll}>
          <div
            className="gui-feed"
            data-overlay-room="padding-bottom 24"
            ref={overlayRoom}
            onKeyDown={(e) => {
              // Browsing messages (Ctrl+Alt+B): the focused message is the cursor.
              const at = e.target as HTMLElement;
              if (!at.classList.contains('msg') || e.ctrlKey || e.metaKey || e.altKey) return;
              const msgs = [...(scroller.current?.querySelectorAll<HTMLElement>('.msg') ?? [])];
              const i = msgs.indexOf(at);
              const go = (j: number) => {
                const el = msgs[Math.max(0, Math.min(msgs.length - 1, j))];
                el?.focus({ preventScroll: true });
                el?.scrollIntoView({ block: 'nearest' });
              };
              const key = e.key;
              if (key === 'ArrowUp' || key === 'k') go(i - 1);
              else if (key === 'ArrowDown' || key === 'j') go(i + 1);
              else if (key === 'Home') go(0);
              else if (key === 'End') go(msgs.length - 1);
              else if (key === 'c') at.querySelector<HTMLElement>('.msg-copy')?.click();
              else if (key === 'm' || key === 'ContextMenu') at.querySelector<HTMLElement>('.msg-more')?.click();
              else if (key === 'r') at.querySelector<HTMLElement>('.msg-snap')?.click();
              else if (key === 'Escape') onReply();
              else return;
              e.preventDefault();
            }}
          >
            {state.hasOlder && allShown && (
              <button type="button" className="btn ghost small gui-older" onClick={() => loadOlder('press')} aria-disabled={older === 'loading' || undefined}>
                {/* As high whatever it says: each of its lines has its room. */}
                {(Object.keys(OLDER_SAYS) as Older[]).map((k) => <span key={k} aria-hidden={k !== olderSays || undefined}>{OLDER_SAYS[k]}</span>)}
              </button>
            )}

            {blank ? (
              <Blank
                recent={onResume ? recent : []}
                onResume={(h) => onResume?.(h)}
                // Not while a first message waits for its agent: they'd be a second one.
                onStart={w.agent && !w.queued && !delivering ? (text) => window.dispatchEvent(new CustomEvent('ah:compose', { detail: { uid: w.uid, text } })) : undefined}
              />
            ) : state.status === 'unavailable' ? (
              <div className="gui-empty">
                <p>{UNAVAILABLE[state.reason ?? ''] ?? 'Nothing to show yet.'}</p>
                <button className="btn small" onClick={onUseTerminal}>
                  Open terminal
                </button>
              </div>
            ) : (
              empty && <div className="gui-empty muted">{state.status === 'connecting' ? (w.runsOn?.online === false ? `${w.runsOn.name} is unavailable. The conversation shows once it's back.` : <AfterABeat ms={300}>Connecting…</AfterABeat>) : 'No messages yet.'}</div>
            )}

            {shown.flatMap((b, i) => [
              ...overAt(i),
              <BlockView key={b.key} block={b} newest={turn.kind === 'working' && i === shown.length - 1} since={inStep && b === end ? began.current : undefined} asks={b === end ? asksYou : undefined} results={state.results} agent={w.agent} snap={snapFor.get(b)} onRestore={restoreSnap} freshAfter={freshAfter.current ?? Infinity} onMenu={openMenu} {...turnEnds.get(b)} landed={Date.now() - (landedAt.current.get(b.key) ?? 0) < 2000} />
            ])}

            {overAt(shown.length)}

            {outgoing.map((o) => (
              <div key={o.id} className={`msg user pending${stood.current.includes(o.id) ? ' stood' : ''}`} data-out={o.id}>
                <div className="bubble"><UserText text={o.text} mine /></div>
                <div className="msg-meta">
                  {o.upload !== undefined ? (
                    // Sent before its files were up: how far they are (the app's UploadBar).
                    <span className="msg-upload" role="status">
                      <span className="upload-ring" style={{ '--upload': o.upload } as React.CSSProperties} aria-hidden />
                      {uploadWords(o)}
                    </span>
                  ) : (
                    <span className="msg-time">{o.state === 'sending' || isDelivering(o, delivering) ? 'Sending…' : time(o.at)}</span>
                  )}
                </div>
              </div>
            ))}

            <NotSent uid={w.uid} failed={failed} />

            {((turn.kind === 'working' && !inStep) || turn.kind === 'background') && <Working turn={turn.kind === 'working' ? { ...turn, since: began.current } : turn} detail={w.status === 'busy' ? w.detail : null} />}

            {/* Its own request stays nearest the box: what it asks besides stands over it, and moves nothing there. */}
            <AskedHere uid={w.uid} open={asks} client={client} onReply={onReply} />
            {waiting && (
              <div className="approval" data-asks={`${w.askId ?? ''} ${w.ask?.dialog?.answered ?? ''}`} ref={approval}>
                <AskPanel ref={askRef} held={askHeld} w={w} client={client} onAnswer={onAnswer} onReply={onReply} onUseTerminal={onUseTerminal} />
              </div>
            )}
          </div>
        </div>
        {railItems.length > 2 && (
          <MessageRail
            items={railItems}
            scroller={scroller}
            onJump={() => {
              dropQuote();
              stick.current = false;
              jumped.current = performance.now();
            }}
            onSeek={(seq) => {
              dropQuote();
              jumpSeq.current = seq; jumpTries.current = 0; jumpKind.current = 'rail';
              setJumpVersion((n) => n + 1);
            }}
          />
        )}
        {/* Where there's no room beside the words, they fade out under the button. */}
        {((waiting && askAway) || ((away || cardAway) && !waiting)) && <span className="gui-latest-ground" data-overlay-room="bottom -16" ref={overlayRoom} aria-hidden />}
        {!waiting && cardAway ? (
          <button key="card" data-overlay-room="bottom 8" ref={overlayRoom} className="gui-latest ask" onWheel={wheelOver} onClick={jumpCard} aria-label="Jump to what the agent asks you" title="Jump to the question">
            <Icon name="arrow-down" size={16} />
            Question
          </button>
        ) : waiting && askAway ? (
          <button key="ask" data-overlay-room="bottom 8" ref={overlayRoom} className="gui-latest ask" onWheel={wheelOver} onClick={jumpAsk} aria-label="Jump to the agent's pending question" title="Jump to the question">
            <Icon name="arrow-down" size={16} />
            Question
          </button>
        ) : (
          // Never over a request that's on show.
          away && !waiting && (
            <button key="latest" data-overlay-room="bottom 8" ref={overlayRoom} className={`gui-latest ${unseen ? 'unseen' : ''}`} onWheel={wheelOver} onClick={() => (haptic('selection'), jumpLatest())} aria-label={unseen ? 'Jump to the newest message, new output' : 'Jump to the newest message'} title="Jump to the newest message">
              <Icon name="arrow-down" size={16} />
              {unseen && 'New'}
            </button>
          )
        )}
        {/* Only a drop that lasts says so: a blip back within the beat says nothing (the app's afterABeat, 800 ms). */}
        {state.status === 'connecting' && blocks.length > 0 && (
          <AfterABeat ms={800}>
            <div className="gui-conn" role="status">
              Reconnecting…
            </div>
          </AfterABeat>
        )}
      </div>
      {preview && <FilePreview {...preview} from={previewFrom.current} onClose={() => ((previewFrom.current = null), setPreview(null))} />}
      {menu && (
        <AhMenu
          label={menu.block.kind === 'user' ? 'Your message' : 'The agent’s message'}
          trigger={menuAnchor}
          open
          onOpenChange={(open) => {
            if (open) return;
            menuAnchor.current?.setAttribute('aria-expanded', 'false');
            setMenu(null);
          }}
          sheet={!!scroller.current?.closest('.mobile-chat')}
          items={messageMenu(menu.block)}
        />
      )}
      {reactions.node}
      {pill && (
        // Over the selection: Quote, and where the session has a terminal, Run (the app's "Send to terminal" on selected words).
        <div className="gui-sel-pills" style={{ left: pill.x, top: pill.y }} onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && window.getSelection()?.isCollapsed && setPill(null)}>
          {/* The selection stays while a pill is pressed. */}
          <button
            className="gui-quote-pill"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              quote(pill.text);
              window.getSelection()?.removeAllRanges();
              setPill(null);
            }}
          >
            <Icon name="reply" size={13} /> Quote
          </button>
          {snippetRun && (
            <button
              className="gui-quote-pill"
              aria-label="Send selection to terminal"
              title={`Send to this session's terminal and run in ${snippetRun.place}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                snippetRun.run(pill.text);
                window.getSelection()?.removeAllRanges();
                setPill(null);
              }}
            >
              <Icon name="terminal" size={13} /> Run
            </button>
          )}
          {snippetRun?.canType && (
            <button
              className="gui-quote-pill"
              aria-label="Type selection in terminal"
              title="Type it in the terminal without running it"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                snippetRun.run(pill.text, false);
                window.getSelection()?.removeAllRanges();
                setPill(null);
              }}
            >
              <Icon name="keyboard" size={13} /> Type
            </button>
          )}
        </div>
      )}
      </TurnLive.Provider>
      </AwaitingTool.Provider>
    </GuiContext.Provider>
  );
});

export default GuiSurface;
