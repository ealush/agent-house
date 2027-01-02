import { noFilesFor, REVIEW_THERE } from './machines.ts';
import { offered, useLate } from './ownAnswers.ts';
import { answered, answersAsk, bring, cameWith, mayAnswerFromAfar, useAskCame, useAskShown } from './askGuard.ts';
import { useClientOf, useWorks } from './useMachine.ts';
import { SessionActionsContext } from './PressMenu.tsx';
import { withCaret } from './withCaret.ts';
import { forwardRef, memo, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { useHardwareKeyboard } from './hardwareKeyboard.ts';
import { canUndoDelete, errorToast, offerTerminal, offerUndo, showError, showMissing } from './ask.tsx';
import { haptic } from './haptic.ts';
import { calm } from './motion.ts';
import { Pressable } from './Pressable.tsx';
import { Icon } from './icons.tsx';
import { ApiError, shellQuote, type HostApi, type SendResult, type Win } from './api.ts';
import { COMING, HostFeaturesContext, Popover } from './ModelPicker.tsx';
import { ComposerOptions, hasSettings } from './ComposerOptions.tsx';
import { useSuggestions } from './Suggest.tsx';
import type { Find } from './suggestions.ts';
import { ComposerMic, DictationFoot, DictationHeard, pasteFiles, useCompletion, useCompletionPicker, useComposerMic } from './composerCore.tsx';
import { useLaunch, useLaunchPalette } from './useLaunch.ts';
import { useTurn } from './turn.ts';
import { addOutgoing, askedById, asWas, dropFailed, endWas, failedSends, failSend, flights, forBox, giveWas, removeOutgoing, sendAgain, setBoxed, takeWas, updateOutgoing, useOutbox, whereIs, withdraw } from './outbox.ts';
import { allOf, bringsBack, useOver, type Rest } from './over.ts';
import type { Kept, KeptAside } from './gui/NotSent.tsx';
import { dropOther, keepOther, letGo, onCleared, onWords, othersOf, wordsVersion, type Words } from './words.ts';
import { onlyHeld } from './pageChange.ts';
import { QueueStandIn } from './QueueRoom.tsx';
import type { QueueTrayHandle } from './QueueTray.tsx';
import { putBack } from './requeue.ts';
import { forNow, forOf, keepFor, OLD, stillFor, type For } from './writtenFor.ts';
import { leaveDraft, NAMELESS, offerFocus, useDraftSync } from './useDraftSync.ts';
import { placeUploads, uploadToken, uploadSummary } from './uploads.ts';
import { attachmentChips, follow, loseChip, moveAttachments, namesIn, uploadAttachments, uploadedAttachments, uploadOf, watchUploads, withAttachments, withoutFile, withoutLost, type Attachment } from './attachments.tsx';
import { removeMention, resolveMention, useFileMentions } from './mentions.ts';
import type { Chip } from './MentionLayer.tsx';
import { findPulls, openPullReview, reviewable, useReviewRepos } from './pullLinks.ts';
import { findReviewLinks, reviewLabel } from './reviewLinks.ts';
import { ReviewContext } from './reviewContext.ts';
import { reviewCalls } from './reviewCalls.ts';
import { dismissToast, toast as showToast } from './toast.tsx';
import { isMac, returnKey } from './shortcuts.ts';
import { mayStop, SPENT_MS } from './spentKey.ts';
import { quietly } from './hostReach.ts';
import { isNetworkError } from './errors.ts';
import { partOf, Plain } from './part.tsx';
import { whenIdle } from './idle.ts';
import { withGuiStyles } from './gui/styles.ts';
import { addSnippet, combine, fromDraft, toParts, type Snippet, type SnippetKind } from './snippets.ts';
import type { Answer } from './answerInBox.ts';
import { sayBox } from './boxSays.ts';
import { full, loadQuotes, quoteInWords, quotes as quotesHere, shown, useQuotes } from './quotesLater.ts';
import { reactionMessage, type Reaction } from './reactions.ts';

/** How long Stop has been there before a finger or a pointer can have been aiming at it. */
const STOP_SETTLES_MS = 350;
/** By when they began: whether the turn chosen in is on still. Chosen before the host had said (a moment after you sent), it's the
 *  one it says next. Known then and not known now, another is just beginning. */
const sameTurn = (chosen: number | null, now: number | null) => chosen === null || chosen === now;
/** What the host says of an answer to a request that has gone. */
const ANSWERED_NOTHING = new Set(['prompt_changed', 'not_waiting', 'already_answered']);
/** A press this soon after one on Send is the same one, pressed twice: not the microphone's, nor Stop's, which come in its place. */
const AGAIN_MS = 700;
/** Send held this long asks when your words go, instead of sending them. */
const HOLD_MS = 450;
/** An empty box you've left stays open this long: a press meant for what's over it lands before that moves. */
const CLOSES_MS = 400;

// What the box opens or shows only at times, each fetched once the page is idle (part.tsx).
/** What + opens. */
const AddMenu = partOf(() => import('./AddMenu.tsx').then((m) => m.AddMenu));
/** When your words go, while the agent works: its choice, over them. */
const WhenMenu = partOf(() => import('./WhenMenu.tsx').then((m) => m.WhenMenu));
/** Looks for what "@", "#" and "/" find. It's here once the list that draws it is: neither is any use without the other. */
let find: Find | null = null;
const withFind = async <T,>(list: Promise<T>): Promise<T> => {
  const [its, m] = await Promise.all([list, import('./suggestions.ts')]);
  find = m.find;
  return its;
};
/** What they find, over them; and the same for a Chief's box. */
const Finder = partOf(() => withFind(import('./Finder.tsx').then((m) => m.Finder)));
const SuggestList = partOf(() => withFind(import('./SuggestList.tsx').then((m) => m.SuggestList)));
/** Words that aren't in the box because others are. */
const OtherWords = partOf(() => import('./OtherWords.tsx').then((m) => m.OtherWords));
const Unsent = partOf(() => import('./OtherWords.tsx').then((m) => m.Unsent));
const SnippetChips = partOf(() => import('./SnippetChips.tsx').then((m) => m.SnippetChips));
const AttachmentTiles = partOf(() => import('./AttachmentTiles.tsx').then((m) => m.AttachmentTiles));
/** What waits for the turn's end. */
const QueueTray = partOf(() => import('./QueueTray.tsx').then((m) => m.QueueTray));
/** A file an attachment opens: on the first open. */
const FilePreview = partOf(() => withGuiStyles(import('./FilePreview.tsx')).then((m) => m.FilePreview), false);
/** The box over the whole conversation, for a long message (CMP-07). */
const wholeBox = () => quietly(() => import('./wholeBox.ts'));
whenIdle(() => void wholeBox().catch(() => {}));
const NOTHING: never[] = [];

/** From this many lines on, the box can have all the height there is. */
const LONG_LINES = 6;

/** The app's blocked-send shake: 7 px, three times, dying away. */
const SHAKE = Array.from({ length: 19 }, (_, i) => {
  const f = i / 18;
  return { transform: `translateX(${(Math.sin(f * Math.PI * 6) * 7 * (1 - f)).toFixed(2)}px)` };
});

/** How many commits the session has made (SES-06), listed in its Stack panel: asked for on open and each time a turn ends. */
function useCommits(client: HostApi, uid: string | undefined, working: boolean): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!uid) return setCount(0);
    if (working) return;
    let live = true;
    reviewCalls(client.base)
      .sessionCommits(uid)
      .then((c) => live && setCount(c.commits.length), () => live && setCount(0));
    return () => {
      live = false;
    };
  }, [client, uid, working]);
  return count;
}

/** The browser grows a text box to its text (CSS field-sizing). */
const SIZES_ITSELF = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content');
/** One line of a field, as its styles say it. */
const lineHeight = (el: HTMLElement) => parseFloat(getComputedStyle(el).lineHeight) || 24;

/** Touch only (a phone, an iPad without a pointer): no keys to name in hints, as keycaps drop there. */
const TOUCH_SCREEN = typeof matchMedia === 'function' && matchMedia('(hover: none) and (pointer: coarse)').matches;

// The message bar under a GUI session. It goes through the server, which types the text
// in now (idle agent, or any shell), queues it while an agent works, or resumes a dead
// session first. A native text box keeps dictation, autocorrect and selection working.
// The terminal view has no composer: its input comes from the shell itself.
//
// Sending is optimistic: the message shows in the feed (or the queue tray above the
// box, while the agent works) the moment you press send, and comes back into the box
// if the server refuses it.
//
// The toolbar under the text: the session's model and effort (switchable live where the
// agent supports it), its mode, recall, attach, voice, and send — or stop while it works.
//
// Pasted, picked or dropped files upload to the host at once and wait above the text as
// tiles (a thumbnail for an image), not as paths in it; sending puts their paths in front
// of the message. A shell composer still types the path in, where a command can use it.
type Props = {
  queueSlot?: HTMLElement | null;
  client: HostApi;
  /** Registry id of the session. */
  target: string;
  agent: string | null;
  /** The session, for its model/effort/mode and working state. */
  w?: Win;
  /** `quiet`: the GUI already shows the message, so no toast for it. */
  onSent: (r: SendResult, opts?: { quiet?: boolean }) => void;
  /** Reload the session list (the queue count) after a queue change here. */
  onChange?: () => void;
  onNotice?: (msg: string) => void;
  onSettingsOpen?: () => void;
  /** Its terminal, for a prompt no card shows (`answer_in_terminal`). */
  onShowTerminal?: () => void;
  /** Hot swap finished: open the replacement window id on this host. */
  onRelaunched?: () => void;
  /** Bumped to pull focus here (e.g. "Reply" on an ask). */
  focusKey?: number;
  /** The focused pane's composer takes the model/effort commands. */
  active?: boolean;
  /** A phone or touch-first tablet gets the mobile writing surface. */
  compact?: boolean;
  /** Live sessions on this host for `#` session autocomplete. */
  sessions?: Win[];
  /**
   * A Chief's box on its Space's page (the app's ChiefComposer): the same box, without the session's
   * settings, queue tray or larger editor; Send says whom it's for.
   */
  chief?: boolean;
};

export type ComposerHandle = { attach: (files: File[]) => void; focus: () => void; /** Focus, for a letter being typed: it goes in where you'd go on. */ write: () => void; insert: (snippet: string) => void };

/** Per session: its box's text, a quote in it as its lines there (quotesInBox.ts). */
const drafts = new Map<string, string>();
/** Per session: where you were in its box, and in which words. In others you go on at their end. */
const places = new Map<string, { at: number; text: string }>();
// Per session, like the text, so switching away and back keeps them.
const attachments = new Map<string, Attachment[]>();
/** Per session: the chips over the words (a reused prompt, a long paste). */
const snippetsBy = new Map<string, Snippet[]>();
/** What can be open over your words. */
type Lid = 'add' | 'when' | 'settings' | 'queue';

// A queued message taken out to edit: the one it goes back in front of when it's
// queued again. Let go once the box is emptied, so a later message isn't moved for it.
const requeueBefore = new Map<string, string>();
/** What was in the box as a message that couldn't go was sent, by its id: changed, the box is as it was, while this page is open. */
const asSent = new Map<string, { typed: string; files: Attachment[]; snippets: Snippet[]; machine: string }>();
/** A box as the host keeps its draft: its chips, then the message with its quotes where they stand, and each file on the host. */
function keptAs(snippets: Snippet[], files: Attachment[], text: string) {
  const said = withFiles(files.filter((f) => f.path), text);
  const q = quotesHere();
  return q?.spots(text).length ? q.toDraft(toParts(snippets), q.fromText(said)) : { text: combine(snippets, said), parts: toParts(snippets) };
}
const withFiles = (files: Attachment[], text: string) => (quotesHere()?.withFiles ?? withAttachments)(files, text);
/** What this page has in a session's box, as one text: its words with their chips and files. The box of its ended page is the same one (Ended.tsx). */
export const boxOf = (uid: string) => combine(snippetsBy.get(uid) ?? [], withFiles((attachments.get(uid) ?? []).filter((f) => f.path), drafts.get(uid) ?? ''));
/** What its ended page has in it by now, for when it runs again. */
export function leaveBox(uid: string, text: string) {
  if (boxOf(uid) === text) return;
  drafts.set(uid, shown(text));
  if (!quotesHere()) asWords.set(uid, false);
  // Its uploaded files are in the text by now; one still on its way, or named there since, keeps its place and its tile.
  attachments.set(uid, (attachments.get(uid) ?? []).filter((f) => !f.path || (f.token && text.includes(`@${f.token}`))));
  snippetsBy.delete(uid);
}
/** Its files not on the host yet, by what the text calls them. */
export const uploadingIn = (uid: string) => (attachments.get(uid) ?? []).filter((f) => !f.path).map((f) => f.token ?? f.name);
// Signed out: nothing you wrote is left for whoever signs in next.
/** Boxes whose text was put in before quotes were here: "> " lines still. True: with one you added there. */
const asWords = new Map<string, boolean>();
onCleared(() => [drafts, places, attachments, snippetsBy, requeueBefore, asSent].forEach((m) => m.clear()));
onCleared(() => (quotesHere()?.forgetQuotes(), quotesHere()?.forgetCopied()));


const toast = (msg: string) => window.dispatchEvent(new CustomEvent('ah:toast', { detail: msg }));

export const ComposerBar = forwardRef<ComposerHandle, Props>(function ComposerBar({ queueSlot, client: hub, target, agent, w, onSent, onChange, onNotice = toast, onSettingsOpen, onShowTerminal, onRelaunched, focusKey, active = false, compact = false, sessions, chief = false }, ref) {
  // A hardware keyboard on a touch screen has keys to name.
  const hardwareKeyboard = useHardwareKeyboard();
  const touchOnly = TOUCH_SCREEN && !hardwareKeyboard;
  const area = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const tray = useRef<QueueTrayHandle>(null);
  const features = useContext(HostFeaturesContext);
  // Files go where the session runs, and are read from there.
  const client = useClientOf(hub, w);
  const works = useWorks(w);
  const machine = w?.runsOn?.id ?? '';
  const noFiles = noFilesFor(w, features(w?.host ?? ''));
  const machines = useContext(SessionActionsContext)?.machines;
  const [text, setText] = useState(() => drafts.get(target) ?? '');
  const filled = useRef('');
  const [busy, setBusy] = useState(false);
  // Messages that couldn't go, each with its id: sent again as it was, it goes under that id, and had the
  // first reached the host after all, the host answers for it instead of typing it twice. And words that
  // aren't in the box because others are (web/words.ts).
  const beside = useSyncExternalStore(onWords, wordsVersion);
  const failures = useMemo(() => failedSends(hub.base, target), [beside, hub, target]);
  const others = useMemo(() => othersOf('draft', hub.base, target), [beside, hub, target]);
  // Just sent: Stop waits a moment before taking Send's place, so a second click or
  // tap meant for Send never lands on Stop and interrupts the turn it just started.
  const [justSent, setJustSent] = useState(false);
  useEffect(() => {
    if (!justSent) return;
    const t = setTimeout(() => setJustSent(false), SPENT_MS);
    return () => clearTimeout(t);
  }, [justSent]);
  const recent = useRef<string[]>([]);
  /** Counts what this session asked, and what was answered: a message from before either isn't its answer now. */
  const asks = useRef(0);
  useEffect(() => void asks.current++, [target, w?.status === 'waiting', w?.askId]);
  // Sends go out one after another, so fast follow-ups keep their order.
  const sending = useRef<Promise<void>>(Promise.resolve());
  const cursor = useRef(-1);
  const beforeRecall = useRef('');
  const isShell = !agent;
  /** A session's message box, the chat over it: everything about a message is in it, or over its words. */
  const box = !isShell && !chief;
  const turn = useTurn(w, target);
  const working = turn.kind === 'working';
  const outbox = useOutbox(target);
  /** What you've just sent that goes in later: the queue's own part, which says it, may still be on its way. */
  const yoursWait = outbox.filter((o) => o.state === 'queued');

  // An upload can finish after you've moved to another session: it lands in that
  // session's list, which this box shows only while it's the one open.
  const [files, setFiles] = useState(() => attachments.get(target) ?? []);
  const current = useRef(target);
  current.current = target;
  /** When the turn it's in began, once the host has said so. */
  const turnNow = useRef<number | null>(null);
  /** Whether this box is still on the page: its session may have ended, moved or been left while a message was on its way. */
  const here = useRef(true);
  useEffect(() => ((here.current = true), () => void (here.current = false)), []);
  function editFiles(uid: string, edit: (list: Attachment[]) => Attachment[], refused?: number) {
    const was = attachments.get(uid) ?? [];
    const file = refused === undefined ? undefined : was.find((f) => f.id === refused);
    const shown = uid === current.current && here.current && area.current;
    const words = drafts.get(uid) ?? '';
    if (shown) loseChip(file, shown, setText);
    else if (file) drafts.set(uid, withoutFile(file, words)?.text ?? words);
    const next = edit(was);
    attachments.set(uid, next);
    if (uid === current.current) setFiles(next);
  }
  function removeFile(id: number) {
    // Its chip goes with it.
    const file = files.find((f) => f.id === id);
    const chip = file && attachmentChips([file], text)[0];
    if (chip) {
      const next = removeMention(text, chip);
      withCaret(area, () => setText(next.text), next.caret);
    }
    editFiles(target, (list) => list.filter((f) => f.id !== id));
    area.current?.focus();
    // Said, as the app does: a tile can go under a finger without its noticing.
    if (file) showToast({ text: `Removed ${file.name}`, icon: 'attach' });
  }
  /** A tile pressed: its file, once it's on the host. */
  function openFile(id: number) {
    const file = files.find((f) => f.id === id);
    if (!file) return;
    if (noFiles) return;
    if (file.path) setPreview(file.path);
    else onNotice(`${file.name} is still uploading`);
  }
  /** Attachments just added: each its token, put in the text where the caret is (a paste's place). */
  function placeFiles(uid: string, added: Attachment[]) {
    const taken = namesIn(attachments.get(uid) ?? [], area.current?.value ?? '');
    for (const f of added) f.token = uploadToken(f.name, taken);
    const tokens = added.map((f) => `@${f.token}`).join(' ');
    const at = area.current?.selectionStart;
    setText((t) => {
      const i = Math.min(at ?? t.length, t.length);
      const pad = i > 0 && !/\s/.test(t[i - 1]) ? ' ' : '';
      placedCaret.current = i + pad.length + tokens.length + 1;
      return `${t.slice(0, i)}${pad}${tokens}${t[i] === ' ' ? '' : ' '}${t.slice(i)}`;
    });
  }
  // The caret after the tokens, in the commit that put them there: a frame later it could land on
  // what came since (text selected to be typed over, collapsed to after the tokens: typed after them).
  const placedCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const caret = placedCaret.current;
    if (caret === null) return;
    placedCaret.current = null;
    area.current?.setSelectionRange(caret, caret);
  }, [text]);
  const [snippets, setSnippets] = useState(() => snippetsBy.get(target) ?? []);
  function editSnippets(uid: string, edit: (list: Snippet[]) => Snippet[]) {
    const next = edit(snippetsBy.get(uid) ?? []);
    snippetsBy.set(uid, next);
    if (uid === current.current) setSnippets(next);
  }
  // A finger swiping down on the box puts the keyboard away (CMP-10, the app's): 16 px, or a
  // flick. Not while the words themselves scroll under it.
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const el = form.current;
    if (!el || !touchOnly) return;
    let start: { y: number; t: number; scrolled: boolean } | null = null;
    const down = (e: TouchEvent) => {
      const a = area.current;
      start = e.touches.length === 1 ? { y: e.touches[0].clientY, t: e.timeStamp, scrolled: !!a && e.target === a && a.scrollTop > 0 } : null;
    };
    const move = (e: TouchEvent) => {
      if (!start) return;
      const dy = e.touches[0].clientY - start.y;
      const fast = Math.abs(dy) > 6 && Math.abs(dy) / Math.max(1, e.timeStamp - start.t) > 0.5;
      if (dy > 0 && !start.scrolled && document.activeElement === area.current && (dy > 16 || fast)) {
        start = null;
        area.current?.blur();
      }
    };
    el.addEventListener('touchstart', down, { passive: true });
    el.addEventListener('touchmove', move, { passive: true });
    return () => {
      el.removeEventListener('touchstart', down);
      el.removeEventListener('touchmove', move);
    };
  }, [touchOnly]);
  // Send Again from a message's menu: sent as it was, when the box is empty; else a chip beside what's there.
  useEffect(() => {
    const onAgain = (e: Event) => {
      const d = (e as CustomEvent<{ uid: string; text: string }>).detail;
      if (d.uid !== target) return;
      const l = latest.current;
      if (l.boxEmpty()) l.submit(false, d.text);
      else {
        editSnippets(target, (list) => addSnippet(list, 'reuse', d.text));
        showToast('Added to your message: send it with what you were writing');
      }
    };
    window.addEventListener('ah:send-again', onAgain);
    return () => window.removeEventListener('ah:send-again', onAgain);
  }, [target]);
  // A quote added from elsewhere (a message's menu, a swipe) goes in where you write; a reused prompt or a long paste is a chip.
  useEffect(() => {
    const onSnippet = (e: Event) => {
      const d = (e as CustomEvent<{ uid: string; kind: SnippetKind; body: string; source?: string }>).detail;
      if (d.uid !== target) return;
      if (d.kind === 'quote') latest.current.quote(d.body);
      else editSnippets(target, (list) => addSnippet(list, d.kind, d.body, d.source));
      requestAnimationFrame(() => area.current?.focus({ preventScroll: true }));
    };
    window.addEventListener('ah:snippet', onSnippet);
    return () => window.removeEventListener('ah:snippet', onSnippet);
  }, [target]);
  // An answer to the question the last reply ends in (gui/ClosingAsk.tsx): under it, here.
  useEffect(() => {
    const onAnswer = (e: Event) => {
      const d = (e as CustomEvent<{ uid: string } & Answer>).detail;
      // Late, on a slow line, it comes without the keyboard: what you press by then is for where you are.
      const late = performance.now() + 300;
      if (d.uid === target) void loadQuotes().then(() => latest.current.target === d.uid && latest.current.answer(d, performance.now() > late));
    };
    window.addEventListener('ah:answer', onAnswer);
    return () => window.removeEventListener('ah:answer', onAnswer);
  }, [target]);
  // A reaction to a reply's block (reactions.ts): sent at once, the block quoted over it, past the box.
  useEffect(() => {
    const onReact = (e: Event) => {
      const d = (e as CustomEvent<{ uid: string; quote: string; reaction: Reaction }>).detail;
      if (d.uid !== target) return;
      latest.current.submit(false, undefined, reactionMessage(d.quote, d.reaction));
    };
    window.addEventListener('ah:react', onReact);
    return () => window.removeEventListener('ah:react', onReact);
  }, [target]);
  // What's pressed on a message that couldn't go, in the conversation (gui/NotSent.tsx), and whether you see it there.
  // The session whose message is out of sight, as its conversation says: asked as the box comes to it, which may have said so before.
  const [keptAside, setKeptAside] = useState<string | null>(null);
  useEffect(() => {
    if (!box) return;
    const onKept = (e: Event) => {
      const { uid, id, act } = (e as CustomEvent<Kept>).detail;
      const f = uid === target && failedSends(hub.base, target).find((f) => f.id === id);
      if (f) latest.current.doKept(f, act);
    };
    const onAside = (e: Event) => {
      const d = (e as CustomEvent<KeptAside>).detail;
      setKeptAside((was) => (d.aside ? d.uid : was === d.uid ? null : was));
    };
    window.addEventListener('ah:kept', onKept);
    window.addEventListener('ah:kept-aside', onAside);
    window.dispatchEvent(new CustomEvent('ah:kept-ask', { detail: target }));
    return () => {
      window.removeEventListener('ah:kept', onKept);
      window.removeEventListener('ah:kept-aside', onAside);
    };
  }, [target, hub, box]);
  // The unsent text also lives on the host, so it follows you to your next device (and a
  // reload): as the message it would send, each uploaded file's path where its chip is, so
  // the box that takes it back has the files again, not chips naming files it doesn't have.
  // Its chips too, first: as the host's `parts` where it keeps them (draftParts), else as words.
  const keepsParts = !!w && (features(w.host)?.draftParts ?? 0) > 0;
  const kept = keptAs(snippets, files, text);
  const inBox = kept.text;
  const draftSync = useDraftSync(hub, target, inBox, restoreDraft, keepsParts ? kept.parts : undefined, area, files.flatMap((f) => (f.path ? [] : [f.token ?? f.name])), machine, w?.draft?.at, w?.agent && w.harnessId ? `${w.agent}:${w.harnessId}` : undefined);
  /** A text as this box's: its quotes as cards, or once they can be (quotesLater.ts). */
  function asBox(all: string) {
    if (!quotesHere() && /^>/m.test(all)) asWords.set(target, false);
    return shown(all);
  }
  /** A draft from the host in the box: its chips, files as tiles and chips again; those still uploading here stay. */
  function restoreDraft(draft: string, parts?: Parameters<typeof fromDraft>[1], lost?: string[]) {
    const { snippets: chips, words: all } = fromDraft(draft, parts);
    // What was still uploading when its page went is on no machine: said, and its chip isn't left naming nothing.
    const words = withoutLost(all, lost);
    editSnippets(target, () => chips);
    const kept = (attachments.get(target) ?? []).filter((f) => !f.path);
    const { uploads, text: rest } = placeUploads(words, namesIn(kept, words));
    const back = uploadedAttachments(uploads, client, machine);
    editFiles(target, () => [...kept, ...back]);
    setText((filled.current = asBox(rest)));
    // Written while the session was on another machine, they're there.
    const others = w && !noFiles ? (machines?.(w.host) ?? []) : [];
    if (others.length) void quietly(() => import('./findAttachments.ts')).then((m) => m.findAttachments(client, back, others, (edit, refused) => editFiles(target, edit, refused)), () => {});
  }
  /** The session whose words are in the box, whether any are your own, and what they were until you took them all away. */
  const tie = useRef<{ of: string; own?: boolean; any?: boolean; said?: string } & Rest>({ of: '' });
  function wrote(now: string, how: string | undefined, over: boolean) {
    if (tie.current.of === target && bringsBack(tie.current, how, text, now)) giveWas(hub.base, target, tie.current.were);
    else if (over && now.trim()) tie.current = { ...tie.current, were: endWas(hub.base, target), text };
  }
  /** What's in the box, kept beside it with what it was: other words are about to be put there. */
  function aside() {
    tie.current = { of: '' };
    const was = takeWas(hub.base, target);
    // One that couldn't go and stands in the box goes along, the one it is.
    for (const f of failures) if (f.boxed && f.text === whole) dismissFailed(f), was.push(f);
    keepOther({ kind: 'draft', base: hub.base, uid: target, ...keptAs(snippets, files, text), was, before: requeueBefore.get(target) });
    requeueBefore.delete(target);
  }
  /** What the words now put in the box were, there with them. */
  function wasThis(o: Words) {
    if (o.before) requeueBefore.set(target, o.before);
    giveWas(hub.base, target, o.kind === 'send' ? [o] : o.was);
  }
  /** Words nobody is named for, put in the box by Use: said there too, until they're changed or sent. */
  const [nameless, setNameless] = useState('');
  const whose = draftSync.from ?? (nameless && nameless === inBox ? NAMELESS : null);
  /** Words kept beside the box put in it, and what was there kept in their place. */
  function takeOther(o: Words) {
    aside();
    dropOther(o);
    restoreDraft(o.text, o.parts, o.lost);
    wasThis(o);
    if (o.unknown) setNameless(o.text);
    requestAnimationFrame(() => area.current?.focus());
  }
  function dismissFailed(f: Words) {
    const notice = dropFailed(f);
    if (notice !== undefined) dismissToast(notice);
  }
  function doKept(f: Words, act: Kept['act']) {
    if (act === 'drop') return pressAway(f);
    if (act === 'again') return submit(false, undefined, { snippets: [], words: f.text, failed: f });
    const was = asSent.get(f.id);
    dismissFailed(f);
    // A file's place in the words is gone once they're sent (it goes in front), and one still uploading here keeps its name.
    if (was && was.machine === machine && (attachments.get(target) ?? []).every((a) => a.path)) {
      aside();
      setText((filled.current = was.typed));
      editFiles(target, () => was.files);
      editSnippets(target, () => was.snippets);
      wasThis(f);
      requestAnimationFrame(() => area.current?.focus());
    } else takeOther(f);
  }
  /** The cross on an unsent message: gone, with the usual six seconds to have the same one back. */
  function pressAway(f: Words) {
    const back = letGo(f);
    dismissFailed(f);
    offerUndo('Unsent message deleted', async () => back());
  }
  /** A message coming back to the box (Edit on a queued one): its uploads as tiles again. What was in the box stands over it. */
  function compose(message: string, before?: string) {
    aside();
    editSnippets(target, () => []);
    editFiles(target, (l) => l.filter((f) => !f.path));
    // Each upload back where it was in the text, as its chip.
    const { uploads, text: rest } = placeUploads(message, namesIn(attachments.get(target) ?? [], message));
    if (before) requeueBefore.set(target, before);
    setText(asBox(rest));
    if (uploads.length) editFiles(target, (l) => [...l, ...uploadedAttachments(uploads, client, machine)]);
    requestAnimationFrame(() => area.current?.focus());
  }

  // Autocomplete: "/" commands and "@" files, for agents (a shell has its own completion).
  const [caret, setCaret] = useState(0);
  // What's being completed (composerCore.tsx, the session's role; a shell's @ and / are the shell's).
  const completion = useCompletion(isShell ? 'shell' : 'session', text, caret);
  const { raw: rawTrigger, trigger } = completion;
  // "#" also completes the reviews on this page's host: their links (web/reviewLinks.ts).
  const reviewHere = useContext(ReviewContext);
  const reviewState = reviewHere?.state ?? null;
  const reviewLinks = useMemo(() => (reviewHere ? { state: reviewState, origin: location.origin } : undefined), [reviewHere, reviewState]);
  /** What finds and draws them is here: a list nobody sees has no keys. */
  const listed = typeof (box ? Finder : SuggestList).use() !== 'string';
  const suggestions = useSuggestions(listed ? find : null, client, target, trigger, undefined, sessions, w?.space || w?.project, reviewLinks);
  const picker = useCompletionPicker(completion, listed ? suggestions : NOTHING, (item, t) => {
    const next = text.slice(0, t.start) + item.value + text.slice(t.end);
    const at = t.start + item.value.length;
    setText(next);
    setCaret(at);
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(at, at);
    });
  }, !isShell && !chief);
  const { suggesting } = picker;
  // One thing is open over your words at a time: what + holds, when they go, the settings, what waits, or what you're naming.
  const [lid, setLid] = useState<Lid | null>(null);
  const dismiss = useRef(completion.dismiss);
  dismiss.current = completion.dismiss;
  const lids = useMemo(() => {
    const set = (which: Lid) => (open: boolean) => {
      if (open) dismiss.current();
      setLid((now) => (open ? which : now === which ? null : now));
    };
    return { add: set('add'), when: set('when'), settings: set('settings'), queue: set('queue') };
  }, []);
  const syncCaret = () => {
    setCaret(area.current?.selectionStart ?? 0);
    keepPlace();
  };
  // A box that opens with words in it has its caret at their start. It goes where you'd go on with your
  // first key in it, not as it opens: until you've acted in it, a newer draft may still fill it.
  const unplaced = useRef(true);
  useLayoutEffect(() => void (unplaced.current = true), [target]);
  function keepPlace() {
    const el = area.current;
    if (el && !unplaced.current) places.set(target, { at: el.selectionStart, text: el.value });
  }
  function takePlace() {
    const el = area.current;
    if (!el || !unplaced.current) return;
    unplaced.current = false;
    const was = places.get(target);
    const at = was?.text === el.value ? was.at : el.value.length;
    if (el.selectionStart === el.selectionEnd && el.selectionStart !== at) el.setSelectionRange(at, at);
  }

  // "@path" naming a file that's there: a chip in the text, opened or removed from it.
  // Not the one the @ completion is still on, and not for a shell (its @ is the shell's).
  const typing = rawTrigger?.kind === 'file' ? rawTrigger.start : undefined;
  const mentions = useFileMentions(isShell || noFiles ? null : client.fs, w?.cwd, text, typing);
  // An attachment is a chip where it was put, too; its name wins over a file's of the same name.
  follow(files, text);
  const named: Chip[] = isShell
    ? []
    : [...mentions.filter((m) => !files.some((f) => f.token === m.path)), ...attachmentChips(files, text).filter((m) => m.start !== typing)];
  // A link to a pull request this host reviews: a chip that opens its review (the agent still gets the link).
  const review = useContext(ReviewContext);
  const reviewRepos = useReviewRepos(!!review && !isShell);
  const pullChips: Chip[] = findPulls(text)
    .filter((p) => reviewable(reviewRepos, p) && !named.some((c) => c.start < p.end && p.start < c.end))
    .map((p) => ({ start: p.start, end: p.end, path: p.url, pull: { repo: p.repo, number: p.number } }));
  // A link to a review here (Copy link, or the "#" completion): a chip that opens it.
  const reviewChips: Chip[] = review && !isShell
    ? findReviewLinks(text, location.origin)
        .filter((r) => !named.some((c) => c.start < r.end && r.start < c.end))
        .map((r) => ({ start: r.start, end: r.end, path: r.url, review: { stack: r.stack, pr: r.pr, label: reviewLabel(review.state, r) } }))
    : [];
  // Quotes stand in the text, each a card over its lines there; what they name is no chip.
  const q = useQuotes();
  const quotes = useMemo(() => q?.spots(text) ?? [], [q, text]);
  const composing = useRef(false);
  /** Put in the box before they were here: its quotes are cards now, the caret where it was. Never under an input method's words. */
  function toCards() {
    const q = quotesHere();
    const yours = asWords.get(target);
    if (!q || yours === undefined || composing.current || target !== current.current) return;
    asWords.delete(target);
    const now = area.current?.value ?? text;
    const to = q.asCards(now, area.current?.selectionEnd ?? now.length, yours);
    if (to.text !== now) withCaret(area, () => setText(to.text), to.caret);
  }
  // Once this is drawn (withCaret), and before any key.
  useLayoutEffect(() => void (q && queueMicrotask(toCards)), [q, target]);
  const chips = [...named, ...pullChips, ...reviewChips].filter((c) => !quotes.some((q) => c.start < q.end && q.start < c.end)).sort((a, b) => a.start - b.start);
  /** The quote the next Backspace takes out. */
  const [marked, setMarked] = useState<number | null>(null);
  const hasQuotes = quotes.length > 0;
  // The chips' layer comes with them, after the first screen: till then the box shows its text as it is.
  const drawn = q && (chips.length > 0 || hasQuotes);
  useEffect(() => {
    if (hasQuotes && area.current) return q!.keepQuotes(area.current, setText, setMarked);
    setMarked(null);
  }, [hasQuotes]);
  /** A quote where you write, or where you last did: the keyboard comes with it. */
  function quote(body: string) {
    takePlace();
    const el = area.current;
    if (!el) return;
    const q = quotesHere();
    if (q && !asWords.has(target)) q.quoteAtCaret(el, body, setText);
    else {
      // Waited for, it went in under what you typed meanwhile.
      asWords.set(target, true);
      quoteInWords(el, body, setText);
      loadQuotes().catch(() => {});
    }
    syncCaret();
  }
  function answer(a: Answer, late: boolean) {
    takePlace();
    if (area.current) quotesHere()!.answer(area.current, a, touchOnly || late, setText);
  }
  useEffect(() => {
    sayBox(target, hasQuotes ? text : '');
    return () => sayBox(target, '');
  }, [target, hasQuotes && text]);
  /** A quote changed where it stands, or taken out by an empty body. */
  const setQuote = (n: number, body: string) => area.current && (q!.editQuote(area.current, n, body, setText), syncCaret());
  // With the machine it was opened on: a session that moves meanwhile doesn't change the file shown.
  const [preview, setPreviewAt] = useState<{ fs: HostApi['fs']; path: string } | null>(null);
  const setPreview = (path: string) => setPreviewAt({ fs: client.fs, path });
  function openChip(m: Chip) {
    if (m.review) {
      review?.open(m.review.stack, m.review.pr);
      return;
    }
    if (m.pull) {
      if (review) void openPullReview(m.pull, review, w && w.host === review.host ? w.uid : undefined).catch((e) => showError(e, "Couldn't open its review"));
      return;
    }
    if (!m.file) return setPreview(resolveMention(w!.cwd, m.path));
    if (noFiles) return;
    if (m.file.path) setPreview(m.file.path);
    else onNotice(`${m.file.name} is still uploading`);
  }
  /** A chip dragged to another place in the text. */
  function moveChip(next: { text: string; caret: number }) {
    cursor.current = -1;
    withCaret(area, () => (setText(next.text), setCaret(next.caret)), next.caret);
  }
  function dropMention(m: Chip) {
    if (m.file) return removeFile(m.file.id);
    moveChip(removeMention(text, m));
  }

  /** "/" or "@" from the + menu: typed where the caret is, so its list opens as it does from the keys. */
  function typeSign(sign: '/' | '#' | '@') {
    const at = Math.min(area.current?.selectionStart ?? text.length, text.length);
    const put = (at > 0 && !/\s/.test(text[at - 1]) ? ' ' : '') + sign;
    cursor.current = -1;
    withCaret(area, () => (setText(text.slice(0, at) + put + text.slice(at)), setCaret(at + put.length)), at + put.length);
    area.current?.focus({ preventScroll: true });
  }

  // "Edit" on a queued message puts its text back here.
  useEffect(() => {
    const onCompose = (e: Event) => {
      const d = (e as CustomEvent<{ uid: string; text: string; before?: string }>).detail;
      if (d.uid !== target) return;
      e.preventDefault();
      latest.current.compose(d.text, d.before);
    };
    window.addEventListener('ah:compose', onCompose);
    return () => window.removeEventListener('ah:compose', onCompose);
  }, [target]);

  useEffect(() => {
    setText(drafts.get(target) ?? '');
    setFiles(attachments.get(target) ?? []);
    setSnippets(snippetsBy.get(target) ?? []);
    cursor.current = -1;
  }, [target]);
  // The session moved to another machine with files waiting here: they go there too, or are let go where
  // they can't, as are ones its draft brings back.
  useEffect(() => {
    const waiting = w ? (attachments.get(target) ?? []).filter((f) => noFiles || (f.on ?? '') !== machine) : [];
    if (!waiting.length) return;
    if (!noFiles) return moveAttachments(client, waiting, (edit, refused) => editFiles(target, edit, refused));
    editFiles(target, (list) => list.filter((f) => !waiting.includes(f)));
    setText((t) => attachmentChips(waiting, t).sort((a, b) => b.start - a.start).reduce((s, chip) => removeMention(s, chip).text, t));
    onNotice(`Attached files were left out: ${w!.runsOn!.name} can't read them yet`);
  }, [target, machine, noFiles, noFiles && files]);
  /** The request that was up as you last wrote: "1" is the answer to that one, and to no other. `filled`: words put in the box, not written now. */
  const writtenFor = useRef<For>({});
  const boxOfWhom = useRef('');
  useEffect(() => {
    const came = boxOfWhom.current !== target;
    if (came) {
      boxOfWhom.current = target;
      filled.current = drafts.get(target) ?? '';
      // Another session's box, its own words not drawn yet (above).
      if (filled.current !== text) return;
    }
    drafts.set(target, text);
    if (text && filled.current === text) return void (writtenFor.current = forOf(target, text) ?? OLD);
    filled.current = '';
    writtenFor.current = forNow(text, w);
    // Empty as the page opens, its draft is still to come from the host, and what it was written for is kept.
    if (text || !came) keepFor(target, writtenFor.current);
  }, [target, text]);
  // New session's first message, which couldn't go: back here as one of ours would be (now, or as the box
  // opens: after the box has taken this session's own words above), or beside what's been typed since as a chip.
  useEffect(() => {
    const onUnsent = (e: Event) => {
      const d = (e as CustomEvent<{ uid: string; text: string }>).detail;
      if (d.uid !== target) return;
      e.preventDefault();
      if (latest.current.boxEmpty()) compose(d.text);
      else editSnippets(target, (list) => addSnippet(list, 'reuse', d.text));
    };
    window.addEventListener('ah:unsent', onUnsent);
    return () => window.removeEventListener('ah:unsent', onUnsent);
  }, [target]);
  // A message a closed page was sending, found nowhere on the host: in an empty box, as one that fails here is.
  useEffect(() => {
    const back = failures.find((f) => forBox.has(f.id));
    if (!back) return;
    forBox.delete(back.id);
    if (box || !latest.current.boxEmpty()) return;
    compose(back.text);
    setBoxed(back, true);
  }, [failures]);
  // An answer of yours that came too late (ownAnswers.ts): in here if there's nothing yet, and the keyboard stays where it is.
  const tooLate = useLate().find((l) => l.d.from?.uid === target && l.sent && !l.picked && !l.offered);
  useEffect(() => {
    if (!tooLate) return;
    const free = latest.current.boxEmpty() && !w?.draft;
    if (free) setText(asBox(tooLate.words));
    offered(tooLate.d.runId, free);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tooLate?.d.runId, target]);
  // What its words were (outbox.ts) holds while they're in the box. With the last of your own gone, or written over at
  // once, they're about no message any more, until an undo or a paste brings them back. Sent or set aside, it has gone along.
  useEffect(() => {
    // Another session's box, its own words not drawn yet (above).
    if ((drafts.get(target) ?? '') !== text) return;
    const own = !!files.reduce((t, f) => (f.token ? t.replace(`@${f.token}`, '') : t), text).replace(/^\u2063*>.*$/gm, '').trim();
    const any = !!text.trim() || !!files.length || !!snippets.length;
    if (!any) requeueBefore.delete(target);
    const had = tie.current.of === target ? tie.current : undefined;
    const ends = (had?.own && !own) || (had?.any && !any);
    tie.current = { ...had, of: target, own, any, said: text, ...(ends ? { were: endWas(hub.base, target), text: had.said } : {}) };
  }, [target, text, files, snippets]);
  const writtenOver = useOver(area);
  useEffect(() => {
    if (focusKey) offerFocus(area.current);
  }, [focusKey]);
  useEffect(() => {
    client
      .prompts()
      .then((p) => (recent.current = p.map((x) => x.text)))
      .catch(() => {});
  }, [client]);

  // Grow with the text, up to the CSS max-height: by the stylesheet's field-sizing where the browser
  // has it (one layout a line), else measured here (setting auto, then the height, lays out twice).
  const [long, setLong] = useState(false);
  const [filling, setFilling] = useState(false);
  const fitHeight = () => {
    const el = area.current;
    if (!el || SIZES_ITSELF || form.current?.hasAttribute('data-whole')) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  };
  useLayoutEffect(() => {
    fitHeight();
    if (box) setLong((is) => (filling ? is && !!text : area.current!.scrollHeight >= LONG_LINES * lineHeight(area.current!)));
    // Past one line, an upright phone's words take the box's whole width over its buttons (styles.css,
    // data-tall). It stays that way until the box is empty: back and forth at the line's end would jump.
    const past = !!text && area.current!.scrollHeight > 50;
    form.current!.toggleAttribute('data-grown', past);
    // Under a request it's one line until here (`opened`).
    if (box && past && !opened.current.now) {
      opened.current.now = true;
      grow();
    }
    const tall = !box && !!text && (form.current!.hasAttribute('data-tall') || (compact && past));
    if (form.current!.hasAttribute('data-tall') === tall) return;
    form.current!.toggleAttribute('data-tall', tall);
    fitHeight();
  }, [text, compact]);
  // Emptied, sent or in another session, it's small again. The words keep the keyboard, and their place.
  useEffect(() => {
    if (!text) setFilling(false);
  }, [text]);
  useEffect(() => setFilling(false), [target]);
  useLayoutEffect(() => {
    if (!filling) return;
    let undo: (() => void) | undefined;
    let over = false;
    wholeBox().then((m) => void (over || (undo = m.fill(form.current!))), () => (setFilling(false), showMissing('Couldn’t make it taller')));
    return () => {
      over = true;
      undo?.();
      fitHeight();
    };
  }, [filling]);
  // Rotation and a split-view resize can both rewrap a draft. One observer for the field's life,
  // not a new one per keystroke.
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fitHeight();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  /**
   * Send pressed with nothing to send (FBK-03, the app's blocked send): it shakes and goes red for a
   * moment, and says why. Under Reduce Motion it only goes red.
   */
  const sendBtn = useRef<HTMLButtonElement>(null);
  function refused() {
    haptic('failure');
    // Send, or the box itself while Send is folded away (Return in an empty box).
    const el: HTMLElement | null = sendBtn.current ?? form.current;
    if (el) {
      el.classList.remove('refused');
      void el.offsetWidth;
      el.classList.add('refused');
      setTimeout(() => el.classList.remove('refused'), 450);
      if (!calm()) el.animate(SHAKE, { duration: 380, easing: 'ease-in-out' });
    }
    showToast({ text: busy ? 'Waiting for the upload to finish' : 'Nothing to send yet', tone: 'error' });
  }

  /** `now`: Send Now (⌘↩ while the agent works): queued, then sent at once, stopping the turn. */
  const askSince = useAskShown(w);
  const askCame = useAskCame(w);
  function submit(now = false, resend?: string, aside?: { snippets: Snippet[]; words: string; failed?: Words }) {
    const stopping = turnNow.current;
    // `resend`: a message sent again as it was (Send Again), from an empty box. `aside`: one sent
    // past the box (a reaction): what's in the box stays there, as it was.
    const typed = aside?.words ?? resend ?? text;
    const sentFiles = resend === undefined && !aside ? files : [];
    const sentSnippets = aside?.snippets ?? (resend === undefined ? snippets : []);
    if ((!typed.trim() && !sentFiles.length && !sentSnippets.length) || busy) return;
    // Written before the agent asked something, or for what it asked before, it's not the answer it would now be taken for.
    const written = resend === undefined && !aside;
    const mine = stillFor(writtenFor.current, w);
    // Gone by now, it's still that one's, and the host refuses it.
    let prompt = (written ? writtenFor.current.ask : w?.askId) || undefined;
    if (w?.ask && written && answersAsk(w.ask, typed)) {
      keepFor(target, (writtenFor.current = forNow(text, w)));
      prompt = writtenFor.current.ask;
      if (!mine || !mayAnswerFromAfar(askSince, askCame, true)) return onNotice(`${w.title} just asked something. Send again to answer it.`);
      answered(w);
    }
    haptic('tap');
    // Files still uploading don't hold Send (CMP-03, as the app's): the message shows at once with
    // their progress, and goes once they're on the host, their paths where their chips were.
    const waitFor = sentFiles.filter((f) => !f.path);
    /** Its files, each on the host once it's there. */
    let ready = sentFiles;
    let draft = waitFor.length ? combine(sentSnippets, full(typed)) : combine(sentSnippets, withFiles(sentFiles, typed));
    const before = aside ? aside.failed?.before : requeueBefore.get(target);
    if (!aside) requeueBefore.delete(target);
    // A working agent queues it; anything else types it in now. The server decides,
    // this only picks where it shows until the server says. Right after a send the
    // session list may not say "working" yet, so a message still landing counts too.
    const landing = outbox.some((o) => o.state === 'queued' || (Date.now() - o.at < 5000 && (o.state === 'sending' || o.state === 'sent'))) || !!w?.delivering;
    // One that couldn't go, sent again: that one, by its line or its words in the box, never another that says the same.
    const again = aside ? aside.failed : failures.find((f) => f.boxed && f.text === draft);
    if (again) dismissFailed(again);
    // Nor taken to change and sent as it was; else the host may have the old one after all, and lets go of it before this one goes.
    const { it, was } = aside ? { it: again, was: again?.was ?? [] } : asWas(hub.base, target, draft, again);
    // The host names the message by our id (`sendId`): asking again with it never types it twice.
    const named = !!w && (features(w.host)?.sendId ?? 0) > 0;
    // A short message flies from the box to its place, in the conversation or in the line of what waits (the app's:
    // up to 240 characters and 3 lines, no files or chips, never under Reduce Motion).
    const field = area.current?.getBoundingClientRect();
    const flies = !!field && !resend && !aside && !isShell && !sentFiles.length && !sentSnippets.length && draft.length <= 240 && draft.split('\n').length <= 4 && !calm();
    const id = addOutgoing(target, draft, (working || landing) && !isShell ? 'queued' : 'sending', it?.id, {
      base: hub.base,
      named,
      was,
      before,
      on: machine,
      lost: waitFor.map((f) => f.token ?? f.name),
      text: waitFor.length ? combine(sentSnippets, withFiles(sentFiles.filter((f) => f.path), typed)) : draft,
    });
    if (flies && field) flights.set(id, { left: field.left, top: field.top + parseFloat(getComputedStyle(area.current!).paddingTop), bottom: field.bottom, at: performance.now() });
    const stopWatching = waitFor.length ? watchUploads(waitFor.map((f) => f.id), (upload) => updateOutgoing(id, { upload, uploads: waitFor.length })) : () => {};
    let at = Date.now();
    const asked = asks.current;
    const lastAsk = w?.lastAskAt;
    if (!aside) {
      recent.current = [draft, ...recent.current.filter((r) => r !== draft)];
      cursor.current = -1;
      setText('');
      setJustSent(true);
      editFiles(target, () => []);
      editSnippets(target, () => []);
      draftSync.saveNow('');
    }
    sending.current = sending.current.then(async () => {
      if (waitFor.length) {
        try {
          const paths = new Map(await Promise.all(waitFor.map(async (f) => [f.id, await (uploadOf(f.id) ?? Promise.reject(new Error(`${f.name} didn't upload`)))] as const)));
          ready = sentFiles.map((f) => (f.path ? f : { ...f, path: paths.get(f.id) }));
          draft = combine(sentSnippets, withFiles(ready, typed));
          at = Date.now();
          updateOutgoing(id, { text: draft, upload: undefined });
        } catch (e) {
          // A file that didn't make it: the message comes back to the box, with the files that did.
          stopWatching();
          const made = sentFiles.filter((f) => f.path);
          const whole = keptAs(sentSnippets, made, typed);
          if (here.current && target === current.current && latest.current.boxEmpty()) {
            setText(typed);
            editFiles(target, (list) => (list.length ? list : (attachments.get(target) ?? []).concat(made)));
            editSnippets(target, () => sentSnippets);
            giveWas(hub.base, target, was);
          } else if (!leaveDraft(hub, target, whole.text, whole.parts, was)) keepOther({ kind: 'draft', base: hub.base, uid: target, ...whole, was });
          removeOutgoing([id]);
          showError(e, "Couldn't send");
          return;
        } finally {
          stopWatching();
        }
      }
      const took = async (result: SendResult) => {
        // Back where it was before the tray shows the server's list, so it never shows at the end.
        if (before && result.outcome === 'queued' && result.queueId) await putBack(client, target, result.queueId, before);
        // Send Now: it went into the queue (the agent works); now it steers. Not the turn that has begun since, which you never saw.
        if (now && result.outcome === 'queued' && result.queueId && (target !== current.current || sameTurn(stopping, turnNow.current))) {
          try {
            const steered = await client.sendNow(target, result.queueId);
            updateOutgoing(id, { state: 'sent', confirmedAt: Date.now() });
            onSent(steered, { quiet: true });
            return;
          } catch (e) {
            if (!offerTerminal(e, "Queued; couldn't send it now", onShowTerminal)) showToast({ text: "Queued; couldn't send it now", detail: (e as Error).message, tone: 'error' });
          }
        }
        updateOutgoing(id, { queueId: result.queueId, state: result.outcome === 'queued' ? 'queued' : 'sent', confirmedAt: Date.now() });
        onSent(result, { quiet: true });
      };
      try {
        await withdraw(client, target, was);
        await took(await client.send(target, draft, true, named ? id : undefined, prompt));
      } catch (first) {
        let e = first;
        let since = false;
        // No answer isn't no: the connection can drop after the host typed it in, and the words
        // back in the box were sent twice. Only that (not a refusal, nor an error the host
        // answered with) is settled before they come back: asked again under its id where the
        // host takes one, else looked for in its queue and conversation.
        if (!(e instanceof ApiError)) {
          try {
            if (named) {
              // A page that was cut off never saw what was asked, and answered, meanwhile: the host says.
              const still = async () => {
                if (target !== current.current) return false;
                await withdraw(client, target, was);
                const now = (await client.state()).windows.find((x) => x.uid === target);
                return !(since = asks.current !== asked || (!!now && now.lastAskAt !== lastAsk));
              };
              const result = await sendAgain(client, target, draft, id, 3, 2000, still, prompt);
              if (result) return await took(result);
            }
            // Not asked again: it may still have gone the first time.
            const there = await whereIs(client, target, { id, text: draft, at, named }, named ? 1 : 3);
            if (there) return updateOutgoing(id, { state: there, confirmedAt: Date.now() });
            // Not there by its id: it never arrived. Not known, and it's said as ever.
            if (since && (await askedById(client, target, id).catch(() => 0)) === null) e = new ApiError('It asked something since', 409, null);
          } catch (again) {
            e = again;
          }
        }
        failSend(hub.base, target, { text: draft, id, named, maybe: !(e instanceof ApiError), asked: since || (e instanceof ApiError && e.code === 'prompt_changed'), on: machine, refusal: e instanceof ApiError ? { at: Date.now(), status: e.status, code: e.code || undefined } : isNetworkError(e) ? { at: Date.now() } : undefined, notice: errorToast(e, "Couldn't send", 'message') });
        removeOutgoing([id]);
        // It stands in the conversation, to send again or change (gui/NotSent.tsx). An answer to what's gone, or files only
        // this page has, are back in the box if that's empty; a newer draft keeps its own.
        const asIs = !since && !(e instanceof ApiError && ANSWERED_NOTHING.has(e.code ?? '')) && !waitFor.length;
        if (box && asIs) {
          if (!aside) asSent.set(id, { typed, files: sentFiles, snippets: sentSnippets, machine });
        } else if (target === current.current && latest.current.boxEmpty()) {
          setText(typed);
          editFiles(target, () => ready);
          editSnippets(target, () => sentSnippets);
          const failed = failedSends(hub.base, target).find((f) => f.id === id);
          if (failed) setBoxed(failed, true);
          if (before) requeueBefore.set(target, before);
        }
      }
    });
  }

  async function stop() {
    try {
      await client.interrupt(target);
      onNotice('Interrupted');
    } catch (e) {
      showError(e, "Couldn't interrupt");
    }
  }

  function recall(step: 1 | -1) {
    const list = recent.current;
    if (!list.length) return;
    if (cursor.current < 0) beforeRecall.current = text;
    cursor.current = Math.max(-1, Math.min(list.length - 1, cursor.current + step));
    setText(cursor.current < 0 ? beforeRecall.current : shown(list[cursor.current]));
    area.current?.focus({ preventScroll: true });
  }

  async function attach(picked: FileList | File[] | null) {
    const list = !picked ? [] : Array.isArray(picked) ? picked : [...picked];
    if (!list.length) return;
    if (noFiles) return onNotice(noFiles);
    if (isShell) {
      setBusy(true);
      try {
        const paths = await Promise.all(list.map((f) => client.upload(f)));
        setText((t) => `${t}${t && !t.endsWith(' ') ? ' ' : ''}${paths.map(shellQuote).join(' ')} `);
        area.current?.focus();
      } catch (e) {
        showError(e, "Couldn't attach that file");
      } finally {
        setBusy(false);
      }
      return;
    }
    // The tile shows at once, from the local file; the upload runs behind it.
    const uid = target;
    const uploads = uploadAttachments(client, list, (edit, refused) => editFiles(uid, edit, refused), (added) => placeFiles(uid, added));
    area.current?.focus();
    await uploads;
  }

  useImperativeHandle(ref, () => ({
    attach: (f) => void attach(f),
    // The session's opening (or Reply) puts you here: a draft on its way still fills the box until you act in it.
    focus: () => offerFocus(area.current),
    write: () => {
      offerFocus(area.current);
      takePlace();
    },
    insert: (snippet: string) => {
      const at = area.current?.selectionStart;
      setText((t) => {
        const i = Math.min(at ?? t.length, t.length);
        const pad = i > 0 && !/\s/.test(t[i - 1]) ? ' ' : '';
        const trail = t[i] === ' ' ? '' : ' ';
        const next = `${t.slice(0, i)}${pad}${snippet}${trail}${t.slice(i)}`;
        const nextCaret = i + pad.length + snippet.length + trail.length;
        requestAnimationFrame(() => {
          area.current?.focus();
          area.current?.setSelectionRange(nextCaret, nextCaret);
        });
        return next;
      });
    },
  }));

  /** Voice input, heard by the host's speech subscription or the browser; text lands in the box for review. */
  const mic = useComposerMic(
    isShell ? 'shell' : 'session',
    {
      text,
      caret: () => area.current?.selectionStart ?? text.length,
      set: (t, at) => withCaret(area, () => setText(t), at),
      empty: () => !text.trim() && !files.length && !snippets.length,
      send: () => void (!busy && (text.trim() || files.length || snippets.length) && submit(latest.current.stops)),
    },
    { client, voice: (w && features(w.host)?.voice) ?? 0 },
  );
  const { listening } = mic;

  // ---------- model / effort / mode chip

  const launch = useLaunch({ client, w, agent, onNotice, onSent, onSettingsOpen, onRelaunched });
  // The box's parts get the same callbacks from one key to the next (each calls the newest), so
  // typing draws the box, not its tray, chips, tiles, settings and buttons too.
  const boxEmpty = () => !text.trim() && !files.length && !snippets.length;
  const latest = useRef({ compose, onChange, removeFile, openFile, editSnippets, quote, answer, target, stop, recall, submit, boxEmpty, typeSign, takeOther, doKept, stops: false });
  latest.current = { compose, onChange, removeFile, openFile, editSnippets, quote, answer, target, stop, recall, submit, boxEmpty, typeSign, takeOther, doKept, stops: false };
  const onTrayChange = useCallback(() => latest.current.onChange?.(), []);
  const onRemoveFile = useCallback((id: number) => latest.current.removeFile(id), []);
  const onUseOther = useCallback((o: Words) => latest.current.takeOther(o), []);
  const onOpenFile = useCallback((id: number) => latest.current.openFile(id), []);
  // A long paste pressed: its words, where it stood, before yours.
  const pastedToWords = useCallback((s: Snippet) => {
    const { editSnippets, target } = latest.current;
    editSnippets(target, (list) => list.filter((x) => x.id !== s.id));
    withCaret(area, () => setText((t) => (t ? `${s.body}\n\n${t}` : s.body)), s.body.length);
    area.current?.focus({ preventScroll: true });
  }, []);
  const onSnippets = useCallback((edit: (list: Snippet[]) => Snippet[]) => latest.current.editSnippets(latest.current.target, edit), []);
  useLaunchPalette(launch, active && !!w);

  const empty = !text.trim() && !files.length && !snippets.length;
  // Faded at whichever edge has more text beyond it (the app's fadeEdges).
  const [fades, setFades] = useState('');
  const fadeEdges = () => {
    const el = area.current;
    if (!el) return;
    const more = el.scrollHeight - el.clientHeight;
    const next = more <= 1 ? '' : `${el.scrollTop > 1 ? 'fade-top' : ''} ${el.scrollTop < more - 1 ? 'fade-bottom' : ''}`.trim();
    setFades((f) => (f === next ? f : next));
  };
  useLayoutEffect(fadeEdges, [text]);
  const canSend = !empty && !busy;
  /** What the box would send, while something stands over it to compare with. */
  const whole = failures.length && files.every((file) => file.path) ? combine(snippets, withFiles(files, text)) : null;
  const outlined = failures.filter((f) => !f.boxed);
  const outlinedSaid = outlined.length > 1 ? `${outlined.length} messages not sent` : outlined[0]?.maybe ? 'May have been sent' : 'Not sent';
  const showStop = !isShell && working && empty && !justSent;
  // What opens stands on the box. Where that leaves it little room, or none (all the height), it opens over the words, on the
  // bottom line. What you're naming never covers what you write: with all the height, the words' field ends over it.
  const naming = box && suggesting && !!trigger;
  useLayoutEffect(() => {
    if (!lid && !naming) return;
    const el = form.current!;
    const measure = () => {
      const { top, bottom, height } = el.getBoundingClientRect();
      const head = parseFloat(getComputedStyle(el).getPropertyValue('--mobile-header-height')) || 64;
      const foot = bottom - el.querySelector('.composer-actions')!.getBoundingClientRect().top;
      // What waits is closed by its line at the box's top: that stays in sight over the list.
      const most = lid === 'queue' ? height - foot - 56 : 999;
      const over = filling || (!!lid && box && top - head < Math.min(height > 150 ? 240 : 112, most));
      el.toggleAttribute('data-over', over);
      el.style.setProperty('--under', `${over ? foot : height}px`);
      el.style.setProperty('--most', `${most}px`);
      // The words may have given way to it.
      if (naming && (filling || area.current!.scrollHeight > area.current!.clientHeight)) void wholeBox().then((m) => m.caretInSight(area.current!), () => {});
    };
    measure();
    // The phone turned, its keyboard there, the window made low: another room for it.
    const watch = new ResizeObserver(measure);
    for (const of of [el, el.closest('.session-main')]) if (of) watch.observe(of);
    return () => watch.disconnect();
  }, [lid, naming, filling, text]);
  // Your words wait for the turn's end unless you choose otherwise, for this message and this turn only: the page may
  // not see the session idle between one turn and the next.
  const began = w?.turnSince ?? w?.busySince ?? null;
  turnNow.current = began;
  const [stopsFor, setStopsFor] = useState<{ of: string; turn: number | null } | null>(null);
  const stops = box && working && !empty && stopsFor?.of === target && sameTurn(stopsFor.turn, began);
  useEffect(() => {
    if (!working || empty) setStopsFor(null);
    else if (began !== null) setStopsFor((c) => (c && c.turn === null ? { ...c, turn: began } : c));
  }, [working, empty, target, began]);
  // A phone's empty box is one line until you're in it. With a request over it, it keeps the shape it has, whoever comes and
  // goes: its answers move for nobody's touch. One line then holds your words too, until they need a second, or a file comes.
  const [inside, setInside] = useState(false);
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  const asksNow = w?.status === 'waiting';
  // A finger's tap isn't over as the keyboard comes here (on an iPhone it comes as the finger lifts, keyboardRide.ts): opened
  // then, whatever moved under the finger would have the rest of it. It opens with the tap's click, or a moment later without one.
  const tapping = useRef(false);
  /** When the page was last pressed. Left without that (the keyboard put away), nothing is meant for what's over an empty
   *  box, which is one line at once, with the keyboard's own way down. */
  const pressed = useRef(-Infinity);
  useEffect(() => {
    if (!compact) return;
    const on = () => void (pressed.current = performance.now());
    for (const type of ['pointerdown', 'pointerup']) window.addEventListener(type, on, true);
    return () => {
      for (const type of ['pointerdown', 'pointerup']) window.removeEventListener(type, on, true);
    };
  }, [compact]);
  function came(to: boolean) {
    clearTimeout(leaving.current);
    // The press that opened it isn't one meant for something else.
    if (to) pressed.current = -Infinity;
    if (to ? !tapping.current : performance.now() - pressed.current > CLOSES_MS) return setInside(to);
    leaving.current = setTimeout(() => {
      tapping.current = false;
      setInside(to);
    }, CLOSES_MS);
  }
  useEffect(() => () => clearTimeout(leaving.current), []);
  const opened = useRef({ of: target, now: false });
  const [, grow] = useReducer((n: number) => n + 1, 0);
  if (opened.current.of !== target) opened.current = { of: target, now: false };
  opened.current.now = box && (!compact || (asksNow ? opened.current.now || files.length + snippets.length > 0 : !empty || inside));
  const open = opened.current.now;
  latest.current.stops = stops;
  // Send held asks when it goes (the words beside + ask it too): what opens is theirs, and the press sends nothing.
  const held = useRef(false);
  const holding = useRef<ReturnType<typeof setTimeout>>(undefined);
  const letGoOfSend = () => clearTimeout(holding.current);
  useEffect(() => letGoOfSend, []);
  const holdSend = () => {
    letGoOfSend();
    holding.current = setTimeout(() => {
      const when = form.current?.querySelector<HTMLElement>('.composer-when');
      if (!when) return;
      held.current = true;
      haptic('threshold');
      if (when.getAttribute('aria-expanded') !== 'true') when.click();
    }, HOLD_MS);
  };
  const landing = outbox.some((o) => o.state === 'queued' || (Date.now() - o.at < 5000 && (o.state === 'sending' || o.state === 'sent'))) || !!w?.delivering;
  const queues = !isShell && (working || landing);
  const chiefName = chief ? w?.title || w?.name || 'Chief' : '';
  const actionLabel = isShell ? 'Run' : chief ? `${queues ? 'Queue for' : 'Send to'} ${chiefName}` : stops ? 'Stop and send' : queues ? 'Send after this turn' : 'Send';
  const settingsShown = !chief && !isShell && hasSettings(launch);
  // What the box says while empty: who gets it, or that it waits its turn. One line at every size; the model is
  // in the options, the keys in the buttons' tooltips.
  const placeholder = isShell ? 'Type a command…' : chief ? `Message ${chiefName}` : queues ? 'Say what’s next' : `Message ${launch.preset?.name ?? 'the agent'}`;
  // Stop comes in where another button was: a press that soon was meant for that one, not for it.
  const stopSince = useRef(0);
  useLayoutEffect(() => {
    if (showStop) stopSince.current = performance.now();
  }, [showStop]);
  // Send is wider while it stops the turn, over where the microphone was. A press does what the button said as it began, and one
  // right behind the change was aimed at what stood there: it does nothing.
  const stopsSince = useRef(-Infinity);
  useLayoutEffect(() => {
    if (stops) stopsSince.current = performance.now();
  }, [stops]);
  const aimed = useRef<'send' | 'stops' | 'neither' | null>(null);
  const sentAt = useRef(-Infinity);
  // By when it began, and counted from Send alone: pressed on and on, Stop is there once that's over.
  const twice = useRef(false);
  const again = (e: React.SyntheticEvent) => {
    if (e.type === 'pointerdown') twice.current = !sendBtn.current?.contains(e.target as Node) && performance.now() - sentAt.current < AGAIN_MS;
    if (twice.current && (e.type === 'pointerdown' || (e.nativeEvent as MouseEvent).detail)) e.stopPropagation();
  };
  const onStop = useCallback((e: { detail: number }) => {
    if (e.detail > 0 && performance.now() - stopSince.current < STOP_SETTLES_MS) return;
    void latest.current.stop();
  }, []);
  // Read in this ah's own checkouts (server/review): what a session on a joined host has pushed is there too.
  const commits = useCommits(client, !chief && !isShell && w && works(REVIEW_THERE) && review ? w.uid : undefined, working);
  const openCommits = useCallback(() => window.dispatchEvent(new CustomEvent('ah:open-panel', { detail: { uid: target, panel: 'stack' } })), [target]);
  const hasOptions = settingsShown || commits > 0;
  const asksWhen = box && working && !empty;
  // A phone's one line has no room for the model's name, nor has the bottom line that says when your words go: there it's the sign.
  const short = compact && (asksWhen || !open);
  // What stood over the words goes with its button.
  useEffect(() => {
    if (!asksWhen) lids.when(false);
  }, [asksWhen]);
  const lidOf = useMemo(() => ({ add: { open: lid === 'add', set: lids.add }, when: { open: lid === 'when', set: lids.when }, queue: { open: lid === 'queue', set: lids.queue } }), [lid, lids]);
  const agentName = launch.preset?.name ?? 'the agent';
  // + in the box's leading corner, on every width (the app's AttachMenu): the same element from key
  // to key (its items reach the newest recall).
  const bare = !text;
  const addMenu = useMemo(
    () => (
      <Popover className="icon-btn composer-add" title="Add to message" label={<Icon name="plus" size={20} />} keepFocus menu="Add to message" held={lidOf.add}>
        {(close) => (
          <AddMenu
            meanwhile={COMING}
            sorry="picker"
            close={close}
            shell={isShell}
            agent={!isShell && !chief}
            touch={touchOnly}
            noFiles={noFiles}
            bare={bare}
            whose={agentName}
            recalled={cursor.current >= 0}
            recent={() => recent.current}
            onOptions={hasOptions && compact && (!bare || showStop) ? () => lids.settings(true) : undefined}
            onFiles={(photos) => {
              if (noFiles) return onNotice(noFiles);
              const input = fileInput.current!;
              input.accept = photos ? 'image/*' : '';
              input.click();
            }}
            onType={(sign) => latest.current.typeSign(sign)}
            onPrevious={() => { latest.current.recall(1); area.current?.focus({ preventScroll: true }); }}
            onRestore={() => { cursor.current = -1; setText(beforeRecall.current); area.current?.focus({ preventScroll: true }); }}
            onReuse={(message) => {
              if (latest.current.boxEmpty()) latest.current.compose(message);
              else editSnippets(target, (list) => addSnippet(list, 'reuse', message));
              area.current?.focus({ preventScroll: true });
            }}
          />
        )}
      </Popover>
    ),
    [isShell, chief, touchOnly, noFiles, bare, target, lidOf, agentName, hasOptions, compact, showStop],
  );
  // The same element while what it shows is the same: typing doesn't draw it again.
  const sendButton = useMemo(
    () =>
      showStop ? (
        <Pressable className="send-btn stop" title={touchOnly ? 'Interrupt the agent' : 'Interrupt the agent (Esc)'} aria-label="Stop" onClick={onStop}>
          <span className="stop-square" />
        </Pressable>
      ) : mic.writing ? (
        // The app's WaitingSend: faded with a ring while what was said is written down; pressed, it
        // goes once it's in (full strength, the ring still turning); pressed again, it won't.
        <Pressable
          type="submit"
          className={`send-btn waiting ${mic.armed ? 'armed' : ''}`}
          aria-label="Send"
          aria-pressed={mic.armed}
          aria-description={mic.armed ? 'Sends once what you said is written down' : 'Writing down what you said'}
          title={mic.armed ? 'Sends once what you said is written down: press again to keep it in the box' : 'Writing down what you said: press to send it once it’s in'}
          onMouseDown={(e) => e.preventDefault()}
        >
          <span className="writing-ring" aria-hidden="true" />
          <Icon name="up" size={18} />
        </Pressable>
      ) : empty && !busy ? null : (
        // Pressing it leaves focus (and a phone's keyboard) in the box, as a messaging app does.
        // Pressable as ever when there's nothing to send: pressed then, it says why (refused).
        <Pressable
          ref={sendBtn}
          type="submit"
          className={`send-btn ${stops ? 'stops' : ''}`}
          aria-disabled={!canSend}
          aria-label={actionLabel}
          title={!queues || stops || touchOnly ? actionLabel : `${actionLabel} (${returnKey()})\n${isMac() ? '⌘' : 'Ctrl+'}${returnKey()} stops it and sends now`}
          onMouseDown={(e) => e.preventDefault()}
          onPointerDown={() => {
            held.current = false;
            aimed.current = !stops ? 'send' : performance.now() - stopsSince.current < STOP_SETTLES_MS ? 'neither' : 'stops';
            if (box && working && canSend) holdSend();
          }}
          onClick={(e) => {
            if (e.detail) sentAt.current = performance.now();
            else aimed.current = null;
          }}
          onPointerUp={letGoOfSend}
          onPointerLeave={letGoOfSend}
          onPointerCancel={letGoOfSend}
        >
          {/* It stops the turn only when you chose so, and says it. */}
          {stops ? (
            <span className="stops-said"><span className="stop-square" /> Stop and send</span>
          ) : isShell ? (
            <span>Run</span>
          ) : (
            <Icon name="up" size={18} />
          )}
        </Pressable>
      ),
    [showStop, canSend, actionLabel, queues, stops, working, empty, busy, isShell, chief, onStop, mic.writing, mic.armed, touchOnly],
  );

  return (
    <>
    <form
      ref={form}
      className={`composer ${!isShell && !chief ? 'message-box' : ''} ${compact ? 'mobile' : ''} ${isShell ? 'cmd' : ''} ${chief ? 'chief' : ''} ${listening ? 'listening' : ''} ${working && !isShell ? 'thinking' : ''}`}
      data-writing={text ? '' : undefined}
      data-stop={showStop ? '' : undefined}
      data-open={open ? '' : undefined}
      data-stops={stops ? '' : undefined}
      data-long={long ? '' : undefined}
      data-lid={(box || lid === 'queue') && (lid || naming) ? '' : undefined}
      data-naming={naming ? '' : undefined}
      aria-label={isShell ? 'Command composer' : 'Message composer'}
      onSubmit={(e) => {
        e.preventDefault();
        // Still writing down what was said: Send goes once it's in (pressed again, it won't).
        const at = aimed.current;
        aimed.current = null;
        if (held.current) return void (held.current = false);
        if (stops && at === 'neither') return;
        if (mic.writing) mic.arm();
        else if (empty || busy) refused();
        else submit(stops && at !== 'send');
      }}
    >
      {w?.cwdGone && box && (
        <p className="folder-gone" role="status"><b>Its folder is gone</b><span className="sr-only">. </span><span>It can answer, not read or change files</span></p>
      )}
      {w && !chief && (
        <QueueTray
          meanwhile={!queueSlot && w.queued + w.unsent + yoursWait.length > 0 ? <QueueStandIn client={client} uid={w.uid} mine={yoursWait} queued={w.queued} unsent={w.unsent} heldReason={w.queueHeld?.reason} heldSince={w.queueHeld?.since} heldOver={w.queueHeld?.by} /> : null}
          key={target}
          ref={tray}
          held={lidOf.queue}
          works={working}
          asks={w.status === 'waiting' && !!w.ask}
          slot={queueSlot}
          client={client}
          uid={target}
          queued={w.queued}
          notSent={w.unsent}
          heldReason={w.queueHeld?.reason}
          heldSince={w.queueHeld?.since}
          heldOver={w.queueHeld?.by}
          canResume={(features(w.host)?.resumeInPlace ?? 0) > 0}
          onShowTerminal={onShowTerminal}
          undoes={canUndoDelete(features(w.host), 2)}
          onChange={onTrayChange}
          on={machine}
        />
      )}
      {box && keptAside === target && outlined.length > 0 && (
        <button type="button" className="kept-aside" aria-label={`${outlinedSaid}: ${uploadSummary(outlined.at(-1)!.text)}`} title="Show it in the conversation" onMouseDown={(e) => e.preventDefault()} onClick={(e) => window.dispatchEvent(new CustomEvent('ah:kept-show', { detail: { uid: target, byKey: !e.detail } }))}>
          <b>{outlinedSaid}</b>
          <bdi>{uploadSummary(outlined.at(-1)!.text)}</bdi>
          <Icon name="chevron-right" size={16} />
        </button>
      )}
      {failures.some((f) => !box || f.boxed) && (
        <Unsent meanwhile={<Plain of={failures.filter((f) => !box || f.boxed)} name={(f) => uploadSummary(f.text)} onUse={(f) => whole !== f.text && (dismissFailed(f), takeOther(f))} onDrop={pressAway} />} failed={failures.filter((f) => !box || f.boxed)} whole={whole} busy={busy} onSend={(f) => submit(false, undefined, { snippets: [], words: f.text, failed: f })} onEdit={(f) => (dismissFailed(f), takeOther(f))} onDrop={pressAway} />
      )}
      {others.length > 0 && (
        <OtherWords meanwhile={<Plain of={others} name={(o) => uploadSummary(o.text)} onUse={onUseOther} onDrop={letGo} />} others={others} onUse={onUseOther} swaps={box && !empty} />
      )}
      {trigger && (suggesting || !listed) && (
        box
          ? <div className="popover opens up"><Finder sorry="picker" {...picker.list} items={suggestions} index={picker.index} kind={trigger.kind} query={trigger.query} onPick={picker.take} sessions={sessions} reviews={reviewState} stands={(features(reviewHere?.host ?? '')?.reviewPullStates ?? 0) >= 1} project={w?.project} /></div>
          : <SuggestList sorry="suggest" {...picker.list} items={suggestions} index={picker.index} kind={trigger.kind} query={trigger.query} onPick={picker.take} />
      )}
      {whose && (
        <div className="composer-from" role="status">
          <Icon name="send" size={12} /> {whose}
        </div>
      )}
      {!isShell && snippets.length > 0 && (
        <SnippetChips meanwhile={<Plain of={snippets} name={(s) => s.body.slice(0, 60)} onDrop={(s) => onSnippets((l) => l.filter((x) => x !== s))} />} snippets={snippets} onChange={onSnippets} onWords={box ? pastedToWords : undefined} />
      )}
      {files.length > 0 && (
        <AttachmentTiles meanwhile={<Plain of={files} name={(f) => f.name} onDrop={(f) => onRemoveFile(f.id)} />} files={files} onRemove={onRemoveFile} onOpen={onOpenFile} />
      )}
      {!box && <DictationHeard heard={mic.heard} />}
      {/* The app's ComposerBox: + in the leading corner, the microphone and Send in the trailing
          one, the words between them; on the line in a box of one, on the last line in a taller one. */}
      <div className="composer-row">
        {addMenu}
        <div className="composer-input">
          {isShell && <span className="prompt-sign">➜</span>}
          <textarea
            data-unsent="kept"
            ref={area}
            rows={1}
            className={`${drawn ? 'has-mentions' : ''} ${fades}`.trim() || undefined}
            value={text}
            // React keeps a text box's default text in step with it, as a node in the page: one came and went
            // on every key, and each `:has()` rule over the box (the screen's, the conversation's) was asked
            // again, the conversation's styles with it. One default, never changed.
            defaultValue=""
            enterKeyHint={touchOnly ? 'enter' : 'send'}
            aria-label={isShell ? 'Command' : 'Message'}
            {...picker.field}
            autoCapitalize={isShell ? 'off' : 'sentences'}
            autoCorrect={isShell ? 'off' : 'on'}
            spellCheck={!isShell}
            placeholder={placeholder}
            onChange={(e) => {
              setLid(null);
              const { value, selectionStart: at } = e.target;
              const { isComposing, inputType } = e.nativeEvent as InputEvent;
              const undone = inputType?.startsWith('history');
              wrote(value, inputType, writtenOver() && !q?.changing());
              // Typed, dropped or corrected into a quote's lines: each stays whole (once an input method is done).
              const whole = !q || isComposing || q.changing() || undone ? null : q.mend(text, value, at);
              if (whole && whole.text !== value) withCaret(area, () => setText(whole.text), whole.caret);
              else setText(value);
              for (const f of failures) setBoxed(f, false);
              cursor.current = -1;
              setCaret(e.target.selectionStart ?? e.target.value.length);
              unplaced.current = false;
              keepPlace();
            }}
            onSelect={syncCaret}
            onCompositionStart={() => void (composing.current = true)}
            onCompositionEnd={(e) => {
              composing.current = false;
              toCards();
              const { value, selectionStart: at } = e.currentTarget;
              const whole = q?.mend(value, value, at);
              if (whole && whole.text !== value) withCaret(area, () => setText(whole.text), whole.caret);
            }}
            onScroll={fadeEdges}
            onFocus={(e) => {
              // An Enter that brought you here (a menu's choice, held or pressed twice) isn't Send's.
              bring(e.currentTarget);
              came(true);
            }}
            onBlur={() => came(false)}
            onPointerDown={(e) => {
              unplaced.current = false;
              tapping.current = e.pointerType !== 'mouse';
            }}
            onClick={() => {
              tapping.current = false;
              if (document.activeElement === area.current) came(true);
              syncCaret();
            }}
            onKeyDown={(e) => {
              if ((!e.altKey || e.getModifierState('AltGraph')) && !onlyHeld(e.nativeEvent)) takePlace();
              // Safari can report the final IME Enter as keyCode 229 after isComposing clears.
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              // The phone's Return is for paragraphs. Hardware keyboards retain Enter-to-send.
              if (touchOnly && e.key === 'Enter' && !e.metaKey && !e.ctrlKey) return;
              if (e.key === 'Enter' && !e.shiftKey && cameWith(e.currentTarget)) return e.preventDefault();
              if (picker.onKey(e)) return;
              // A finger leaves the keyboard here while something is open over the words: Escape puts that away, and stops nothing.
              if (e.key === 'Escape' && lid) {
                e.preventDefault();
                return setLid(null);
              }
              if (e.key === 'Escape' && filling) {
                e.preventDefault();
                return setFilling(false);
              }
              if (e.key === 'Escape' && !text && !files.length && !snippets.length && working && !isShell) {
                // Like the agent's own Esc: an empty composer stops the turn.
                e.preventDefault();
                if (mayStop()) stop();
              } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && working && !empty && !isShell) {
                // Send Now, as the app's ⌘↩: past the queue, stopping the turn.
                e.preventDefault();
                haptic('threshold');
                submit(true);
              } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                // An empty box steers the next queued message, like its Steer button; with none, it says why.
                if (mic.writing) mic.arm();
                else if (empty) {
                  if (mayStop() && !tray.current?.steerFirst()) refused();
                } else submit(stops);
              } else if (e.key === 'ArrowUp' && (!text || cursor.current >= 0)) {
                e.preventDefault();
                recall(1);
              } else if (e.key === 'ArrowDown' && cursor.current >= 0) {
                e.preventDefault();
                recall(-1);
              }
            }}
            onPaste={(e) => {
              const over = allOf(e.currentTarget);
              if (q?.pasteQuotes(e, e.currentTarget, setText)) wrote(e.currentTarget.value, 'insertFromPaste', over);
              else pasteFiles(attach, isShell ? undefined : (pasted) => editSnippets(target, (list) => addSnippet(list, 'paste', pasted)))(e);
            }}
          />
          {long && (
            <button type="button" className="composer-expand" aria-pressed={filling} aria-label="All the height for your message" title={filling ? 'Back to a small box (Esc)' : 'All the height for your message'} onMouseDown={(e) => e.preventDefault()} onClick={() => setFilling(!filling)}>
              <Icon name={filling ? 'shrink' : 'expand'} size={15} />
            </button>
          )}
          {box && <DictationHeard heard={mic.heard} />}
          {box && mic.tidied && !listening && !mic.writing && (
            <p className="dictation-tidied" role="status">
              <span>Tidied up</span>
              <button type="button" className="btn" onMouseDown={(e) => e.preventDefault()} onClick={mic.asSaid}>Use what I said</button>
            </p>
          )}
          {drawn && <q.MentionLayer area={area} text={text} mentions={chips} quotes={quotes} card={(n, lines) => <q.QuoteCard body={quotes[n].body} lines={lines} marked={marked === n} onChange={(body) => setQuote(n, body)} />} onOpen={openChip} onRemove={dropMention} onMove={moveChip} />}
        </div>
        {/* The bottom line's middle: what your words go to, and when they go while it works. */}
        {hasOptions && <ComposerOptions launch={launch} settings={settingsShown} commits={commits} onCommits={openCommits} active={active} open={lid === 'settings'} onOpen={lids.settings} short={short} />}
        {asksWhen && (
          <Popover className="composer-when" title={stops ? 'Stops the turn and sends your words now' : 'Your words go in once this turn is over'} name={`When it goes: ${stops ? 'now' : 'after this turn'}`} label={<><Icon name="clock" size={15} /><span>{stops ? 'Now' : 'After this turn'}</span></>} keepFocus menu="When it goes" held={lidOf.when}>
            {(close) => (
              <WhenMenu
                meanwhile={COMING}
                sorry="picker"
                now={stops}
                since={turn.kind === 'working' ? turn.since : Date.now()}
                detail={w?.detail}
                touch={touchOnly}
                onPick={(now) => {
                  setStopsFor(now ? { of: target, turn: began } : null);
                  close();
                  area.current?.focus({ preventScroll: true });
                }}
              />
            )}
          </Popover>
        )}
        <div className="composer-actions" onPointerDownCapture={again} onClickCapture={again}>
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => {
            attach(e.target.files);
            // Picking the same file again should attach it again.
            e.target.value = '';
          }} />
          <ComposerMic mic={mic} />
          {sendButton}
        </div>
      </div>
      {listening && <DictationFoot mic={mic} />}
    </form>
    {preview && (
      <FilePreview {...preview} onClose={() => setPreviewAt(null)} onMissing={() => (setPreviewAt(null), showMissing('Couldn’t open the file'))} />
    )}
    </>
  );
});
