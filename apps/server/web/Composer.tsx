import { noFilesFor, REVIEW_THERE } from './machines.ts';
import { answersAsk, mayAnswer, useAskShown } from './askGuard.ts';
import { useClientOf, useWorks } from './useMachine.ts';
import { SessionActionsContext } from './PressMenu.tsx';
import { withCaret } from './withCaret.ts';
import { forwardRef, memo, Suspense, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useHardwareKeyboard } from './hardwareKeyboard.ts';
import { errorToast, showError } from './ask.tsx';
import { haptic } from './haptic.ts';
import { calm } from './motion.ts';
import { Pressable } from './Pressable.tsx';
import { Icon } from './icons.tsx';
import { ApiError, shellQuote, type HostApi, type SendResult, type Win } from './api.ts';
import { HostFeaturesContext, Popover } from './ModelPicker.tsx';
import { ComposerOptions, hasSettings, inForce } from './ComposerOptions.tsx';
import { SuggestList, useSuggestions } from './Suggest.tsx';
import { ComposerMic, DictationFoot, DictationHeard, pasteFiles, useCompletion, useCompletionPicker, useComposerMic } from './composerCore.tsx';
import { useLaunch, useLaunchPalette } from './useLaunch.ts';
import { useTurn } from './turn.ts';
import { addOutgoing, flights, landed, removeOutgoing, sendAgain, unsent, updateOutgoing, useOutbox } from './outbox.ts';
import type { QueueTrayHandle } from './QueueTray.tsx';
import { putBack } from './requeue.ts';
import { offerFocus, useDraftSync } from './useDraftSync.ts';
import { StateLabel } from './states.tsx';
import { placeUploads, uploadToken, uploadSummary } from './uploads.ts';
import { AttachmentTiles, attachmentChips, findAttachments, moveAttachments, uploadAttachments, uploadedAttachments, uploadOf, watchUploads, withAttachments, type Attachment } from './attachments.tsx';
import { moveMention, removeMention, resolveMention, useFileMentions } from './mentions.ts';
import { MentionLayer, type Chip } from './MentionLayer.tsx';
import { findPulls, openPullReview, reviewable, useReviewRepos } from './pullLinks.ts';
import { findReviewLinks, reviewLabel } from './reviewLinks.ts';
import { ReviewContext } from './reviewContext.ts';
import { reviewApi } from './reviewApi.ts';
import { FilePreview } from './FilePreview.tsx';
import { dismissToast, toast as showToast } from './toast.tsx';
import { isMac, runCommand } from './shortcuts.ts';
import { lazyRetry } from './hostReach.ts';
import { SnippetChips } from './SnippetChips.tsx';
import { addSnippet, combine, fromDraft, toParts, type Snippet, type SnippetKind } from './snippets.ts';
import { reactionMessage, type Reaction } from './reactions.ts';

/** The larger editor for a long draft (CMP-07), loaded when first opened. */
const DraftEditor = lazyRetry(() => import('./DraftEditor.tsx'));
/** The queue tray: only once something's queued is it more than nothing, so it isn't in the page's first load. */
const QueueTray = lazyRetry(() => import('./QueueTray.tsx').then((m) => ({ default: m.QueueTray })));

/** A draft this long (characters, or lines) offers the larger editor, as the app's does. */
const OUTGROWN_CHARS = 600;
const OUTGROWN_LINES = 7;

/** The placeholder's hints, the first ones that fit the box's width (the app drops them from the end). */
function fitting(parts: string[], width: number): string {
  let out = parts[0];
  for (const p of parts.slice(1)) {
    const next = `${out} · ${p}`;
    if (next.length * 7.4 > width) break;
    out = next;
  }
  return out;
}

/** The app's blocked-send shake: 7 px, three times, dying away. */
const SHAKE = Array.from({ length: 19 }, (_, i) => {
  const f = i / 18;
  return { transform: `translateX(${(Math.sin(f * Math.PI * 6) * 7 * (1 - f)).toFixed(2)}px)` };
});

/**
 * "Commits 3" beside the session's settings once it has committed (SES-06, the app's Commits chip):
 * it opens the Stack panel, where they're listed. Asked for on open and each time a turn ends.
 */
const CommitsChip = memo(function CommitsChip({ client, uid, working, onCount }: { client: HostApi; uid: string; working: boolean; onCount: (count: number) => void }) {
  const [count, setCount] = useState(0);
  useEffect(() => onCount(count), [count, onCount]);
  useEffect(() => {
    if (working) return;
    let live = true;
    reviewApi(client.base)
      .sessionCommits(uid)
      .then((c) => live && setCount(c.commits.length), () => live && setCount(0));
    return () => {
      live = false;
    };
  }, [client, uid, working]);
  if (!count) return null;
  return (
    <button type="button" className="tool-chip commits-chip" title="The commits this session made" onClick={() => window.dispatchEvent(new CustomEvent('ah:open-panel', { detail: { uid, panel: 'stack' } }))}>
      <Icon name="branch" size={14} />
      <span>Commits {count}</span>
    </button>
  );
});

/** The browser grows a text box to its text (CSS field-sizing). */
const SIZES_ITSELF = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content');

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
  /** Hot swap finished: open the replacement window id on this host. */
  onRelaunched?: (uid: string) => void;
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

export type ComposerHandle = { attach: (files: File[]) => void; focus: () => void; insert: (snippet: string) => void };

const drafts = new Map<string, string>();
// Per session, like the text, so switching away and back keeps them.
const attachments = new Map<string, Attachment[]>();
/** Per session: the chips over the words (a quoted reply, a reused prompt, a long paste). */
const snippetsBy = new Map<string, Snippet[]>();
// A queued message taken out to edit: the one it goes back in front of when it's
// queued again. Let go once the box is emptied, so a later message isn't moved for it.
const requeueBefore = new Map<string, string>();
/**
 * Per session: a message that came back to the box after its send failed, with its id. Sent
 * again as it was, it goes under that id: had the first reached the host after all, the host
 * answers for it instead of typing it twice.
 */
const cameBack = new Map<string, { text: string; id: string; notice: number }>();


const toast = (msg: string) => window.dispatchEvent(new CustomEvent('ah:toast', { detail: msg }));

export const ComposerBar = forwardRef<ComposerHandle, Props>(function ComposerBar({ queueSlot, client: hub, target, agent, w, onSent, onChange, onNotice = toast, onSettingsOpen, onRelaunched, focusKey, active = false, compact = false, sessions, chief = false }, ref) {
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
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(() => cameBack.get(target));
  // Just sent: Stop waits a moment before taking Send's place, so a second click or
  // tap meant for Send never lands on Stop and interrupts the turn it just started.
  const [justSent, setJustSent] = useState(false);
  useEffect(() => {
    if (!justSent) return;
    const t = setTimeout(() => setJustSent(false), 700);
    return () => clearTimeout(t);
  }, [justSent]);
  const recent = useRef<string[]>([]);
  // Sends go out one after another, so fast follow-ups keep their order.
  const sending = useRef<Promise<void>>(Promise.resolve());
  const cursor = useRef(-1);
  const beforeRecall = useRef('');
  const isShell = !agent;
  const turn = useTurn(w, target);
  const working = turn.kind === 'working';
  const outbox = useOutbox(target);

  // An upload can finish after you've moved to another session: it lands in that
  // session's list, which this box shows only while it's the one open.
  const [files, setFiles] = useState(() => attachments.get(target) ?? []);
  const current = useRef(target);
  current.current = target;
  function editFiles(uid: string, edit: (list: Attachment[]) => Attachment[]) {
    const next = edit(attachments.get(uid) ?? []);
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
    const taken = new Set((attachments.get(uid) ?? []).flatMap((f) => (f.token ? [f.token] : [])));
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
  // A finger swiping down on the box puts the settings away, or else the keyboard (CMP-10, the
  // app's): 16 px, or a flick; swiping up brings the settings out. Not while the words themselves
  // scroll under it.
  const form = useRef<HTMLFormElement>(null);
  const [trayOpen, setTrayOpen] = useState(false);
  const trayShown = useRef({ open: false, has: false });
  useEffect(() => {
    const el = form.current;
    if (!el || !touchOnly) return;
    let start: { y: number; t: number; scrolled: boolean; scrolls: boolean } | null = null;
    const down = (e: TouchEvent) => {
      const a = area.current;
      const inText = !!a && e.target === a;
      start = e.touches.length === 1 ? { y: e.touches[0].clientY, t: e.timeStamp, scrolled: inText && a.scrollTop > 0, scrolls: inText && a.scrollHeight > a.clientHeight + 1 } : null;
    };
    const move = (e: TouchEvent) => {
      if (!start) return;
      const dy = e.touches[0].clientY - start.y;
      const fast = Math.abs(dy) > 6 && Math.abs(dy) / Math.max(1, e.timeStamp - start.t) > 0.5;
      if (dy < 0 && !start.scrolls && trayShown.current.has && !trayShown.current.open && (dy < -24 || fast)) {
        start = null;
        haptic('selection');
        setTrayOpen(true);
      } else if (dy > 0 && trayShown.current.open && (dy > 16 || fast)) {
        start = null;
        setTrayOpen(false);
      } else if (dy > 0 && !start.scrolled && document.activeElement === area.current && (dy > 16 || fast)) {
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
  // A quote, a reused prompt or a long paste added from elsewhere (a message's menu, a swipe): a chip here.
  useEffect(() => {
    const onSnippet = (e: Event) => {
      const d = (e as CustomEvent<{ uid: string; kind: SnippetKind; body: string; source?: string }>).detail;
      if (d.uid !== target) return;
      editSnippets(target, (list) => addSnippet(list, d.kind, d.body, d.source));
      requestAnimationFrame(() => area.current?.focus({ preventScroll: true }));
    };
    window.addEventListener('ah:snippet', onSnippet);
    return () => window.removeEventListener('ah:snippet', onSnippet);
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
  // The unsent text also lives on the host, so it follows you to your next device (and a
  // reload): as the message it would send, each uploaded file's path where its chip is, so
  // the box that takes it back has the files again, not chips naming files it doesn't have.
  // Its chips too, first: as the host's `parts` where it keeps them (draftParts), else as words.
  const keepsParts = !!w && (features(w.host)?.draftParts ?? 0) > 0;
  const draftSync = useDraftSync(hub, target, combine(snippets, withAttachments(files.filter((f) => f.path), text)), restoreDraft, keepsParts ? toParts(snippets) : undefined, area);
  /** A draft from the host in the box: its chips, files as tiles and chips again; those still uploading here stay. */
  function restoreDraft(draft: string, parts?: Parameters<typeof fromDraft>[1]) {
    const { snippets: chips, words } = fromDraft(draft, parts);
    editSnippets(target, () => chips);
    const kept = (attachments.get(target) ?? []).filter((f) => !f.path);
    const { uploads, text: rest } = placeUploads(words, new Set(kept.flatMap((f) => (f.token ? [f.token] : []))));
    const back = uploadedAttachments(uploads, client, machine);
    editFiles(target, () => [...kept, ...back]);
    setText(rest);
    // Written while the session was on another machine, they're there.
    const others = w && !noFiles ? (machines?.(w.host) ?? []) : [];
    if (others.length) void findAttachments(client, back, others, (edit) => editFiles(target, edit));
  }
  /** A message coming back to the box (Edit on a queued one): its uploads as tiles again. */
  function compose(message: string, before?: string) {
    // Each upload back where it was in the text, as its chip.
    const { uploads, text: rest } = placeUploads(message, new Set((attachments.get(target) ?? []).flatMap((f) => (f.token ? [f.token] : []))));
    if (before) requeueBefore.set(target, before);
    else requeueBefore.delete(target);
    setText(rest);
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
  const suggestions = useSuggestions(client, target, trigger, undefined, sessions, w?.space || w?.project, reviewLinks);
  const picker = useCompletionPicker(completion, suggestions, (item, t) => {
    const next = text.slice(0, t.start) + item.value + text.slice(t.end);
    const at = t.start + item.value.length;
    setText(next);
    setCaret(at);
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(at, at);
    });
  });
  const { suggesting } = picker;
  const syncCaret = () => setCaret(area.current?.selectionStart ?? 0);

  // "@path" naming a file that's there: a chip in the text, opened or removed from it.
  // Not the one the @ completion is still on, and not for a shell (its @ is the shell's).
  const typing = rawTrigger?.kind === 'file' ? rawTrigger.start : undefined;
  const mentions = useFileMentions(isShell || noFiles ? null : client.fs, w?.cwd, text, typing);
  // An attachment is a chip where it was put, too; its name wins over a file's of the same name.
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
  const chips = [...named, ...pullChips, ...reviewChips].sort((a, b) => a.start - b.start);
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
  function moveChip(m: Chip, to: number) {
    const next = moveMention(text, m, to, chips.filter((c) => c.start !== m.start));
    if (next.text === text) return;
    cursor.current = -1;
    withCaret(area, () => (setText(next.text), setCaret(next.caret)), next.caret);
  }
  function dropMention(m: Chip) {
    if (m.file) return removeFile(m.file.id);
    const next = removeMention(text, m);
    cursor.current = -1;
    withCaret(area, () => (setText(next.text), setCaret(next.caret)), next.caret);
  }

  // "Edit" on a queued message puts its text back here.
  useEffect(() => {
    const onCompose = (e: Event) => {
      const d = (e as CustomEvent<{ uid: string; text: string; before?: string }>).detail;
      if (d.uid !== target) return;
      compose(d.text, d.before);
    };
    window.addEventListener('ah:compose', onCompose);
    return () => window.removeEventListener('ah:compose', onCompose);
  }, [target]);

  useEffect(() => {
    setText(drafts.get(target) ?? '');
    setFailed(cameBack.get(target));
    setFiles(attachments.get(target) ?? []);
    setSnippets(snippetsBy.get(target) ?? []);
    cursor.current = -1;
  }, [target]);
  // The session moved to another machine with files waiting here: they go there too, or are let go where
  // they can't, as are ones its draft brings back.
  useEffect(() => {
    const waiting = w ? (attachments.get(target) ?? []).filter((f) => noFiles || (f.on ?? '') !== machine) : [];
    if (!waiting.length) return;
    if (!noFiles) return moveAttachments(client, waiting, (edit) => editFiles(target, edit));
    editFiles(target, (list) => list.filter((f) => !waiting.includes(f)));
    setText((t) => attachmentChips(waiting, t).sort((a, b) => b.start - a.start).reduce((s, chip) => removeMention(s, chip).text, t));
    onNotice(`Attached files were left out: ${w!.runsOn!.name} can't read them yet`);
  }, [target, machine, noFiles, noFiles && files]);
  useEffect(() => {
    drafts.set(target, text);
  }, [target, text]);
  // New session's first message, which couldn't go: back here as one of ours would be (now, or as the box
  // opens: after the box has taken this session's own words above), or beside what's been typed since as a chip.
  useEffect(() => {
    const onUnsent = () => {
      const back = unsent.get(target);
      if (back === undefined) return;
      unsent.delete(target);
      if (latest.current.boxEmpty()) compose(back);
      else editSnippets(target, (list) => addSnippet(list, 'reuse', back));
    };
    onUnsent();
    window.addEventListener('ah:unsent', onUnsent);
    return () => window.removeEventListener('ah:unsent', onUnsent);
  }, [target]);
  useEffect(() => {
    if (!text.trim() && !files.length && !snippets.length) requeueBefore.delete(target);
  }, [target, text, files, snippets]);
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
  const fitHeight = () => {
    const el = area.current;
    if (!el || SIZES_ITSELF) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  };
  useLayoutEffect(fitHeight, [text]);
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
  function submit(now = false, resend?: string, aside?: { snippets: Snippet[]; words: string }) {
    // `resend`: a message sent again as it was (Send Again), from an empty box. `aside`: one sent
    // past the box (a reaction): what's in the box stays there, as it was.
    const typed = aside?.words ?? resend ?? text;
    const sentFiles = resend === undefined && !aside ? files : [];
    const sentSnippets = aside?.snippets ?? (resend === undefined ? snippets : []);
    if ((!typed.trim() && !sentFiles.length && !sentSnippets.length) || busy) return;
    // Written before the agent asked something, it's a message, not the answer it would now be taken for.
    if (w?.ask && resend === undefined && !aside && !mayAnswer(askSince) && answersAsk(w.ask, typed)) return onNotice(`${w.title} just asked something. Send again to answer it.`);
    haptic('tap');
    setTrayOpen(false);
    // Files still uploading don't hold Send (CMP-03, as the app's): the message shows at once with
    // their progress, and goes once they're on the host, their paths where their chips were.
    const waitFor = sentFiles.filter((f) => !f.path);
    let draft = waitFor.length ? combine(sentSnippets, typed) : combine(sentSnippets, withAttachments(sentFiles, typed));
    const before = requeueBefore.get(target);
    requeueBefore.delete(target);
    // A working agent queues it; anything else types it in now. The server decides,
    // this only picks where it shows until the server says. Right after a send the
    // session list may not say "working" yet, so a message still landing counts too.
    const landing = outbox.some((o) => o.state === 'queued' || (Date.now() - o.at < 5000 && (o.state === 'sending' || o.state === 'sent'))) || !!w?.delivering;
    const again = cameBack.get(target);
    if (again?.text === draft) {
      dismissToast(again.notice);
      cameBack.delete(target);
      setFailed(undefined);
    }
    // A short message, typed in now, flies from the box to its place (the app's: up to 240 characters and
    // 3 lines, no files or chips, not while the agent works, never under Reduce Motion).
    const field = area.current?.getBoundingClientRect();
    const flies = !!field && !resend && !aside && !isShell && !working && !landing && !sentFiles.length && !sentSnippets.length && draft.length <= 240 && draft.split('\n').length <= 4 && !calm();
    const id = addOutgoing(target, draft, (working || landing) && !isShell ? 'queued' : 'sending', again?.text === draft ? again.id : undefined);
    if (flies && field) flights.set(id, { left: field.left, bottom: field.bottom, at: performance.now() });
    const stopWatching = waitFor.length ? watchUploads(waitFor.map((f) => f.id), (upload) => updateOutgoing(id, { upload, uploads: waitFor.length })) : () => {};
    let at = Date.now();
    // The host names the message by our id (`sendId`): asking again with it never types it twice.
    const named = !!w && (features(w.host)?.sendId ?? 0) > 0;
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
          draft = combine(sentSnippets, withAttachments(sentFiles.map((f) => (f.path ? f : { ...f, path: paths.get(f.id) })), typed));
          at = Date.now();
          updateOutgoing(id, { text: draft, upload: undefined });
        } catch (e) {
          // A file that didn't make it: the message comes back to the box, with the files that did.
          stopWatching();
          removeOutgoing([id]);
          if (target === current.current) setText((t) => t || typed);
          editFiles(target, (list) => (list.length ? list : (attachments.get(target) ?? []).concat(sentFiles.filter((f) => f.path))));
          editSnippets(target, (list) => (list.length ? list : sentSnippets));
          showError(e, "Couldn't send");
          return;
        } finally {
          stopWatching();
        }
      }
      const took = async (result: SendResult) => {
        // Back where it was before the tray shows the server's list, so it never shows at the end.
        if (before && result.outcome === 'queued' && result.queueId) await putBack(client, target, result.queueId, before);
        // Send Now: it went into the queue (the agent works); now it steers.
        if (now && result.outcome === 'queued' && result.queueId) {
          try {
            const steered = await client.sendNow(target, result.queueId);
            updateOutgoing(id, { state: 'sent', confirmedAt: Date.now() });
            onSent(steered, { quiet: true });
            return;
          } catch (e) {
            showToast({ text: "Queued; couldn't send it now", detail: (e as Error).message, tone: 'error' });
          }
        }
        updateOutgoing(id, { queueId: result.queueId, state: result.outcome === 'queued' ? 'queued' : 'sent', confirmedAt: Date.now() });
        onSent(result, { quiet: true });
      };
      try {
        await took(await client.send(target, draft, true, named ? id : undefined));
      } catch (first) {
        let e = first;
        // No answer isn't no: the connection can drop after the host typed it in, and the words
        // back in the box were sent twice. Only that (not a refusal, nor an error the host
        // answered with) is settled before they come back: asked again under its id where the
        // host takes one, else looked for in its queue and conversation.
        if (!(e instanceof ApiError)) {
          try {
            if (named) {
              const result = await sendAgain(client, target, draft, id);
              if (result) return await took(result);
            } else {
              const there = await landed(client, target, { text: draft, at });
              if (there) return updateOutgoing(id, { state: there, confirmedAt: Date.now() });
            }
          } catch (again) {
            e = again;
          }
        }
        removeOutgoing([id]);
        const notice = errorToast(e, "Couldn't send");
        cameBack.set(target, { text: draft, id, notice });
        // A newer draft keeps its own attachments. The failed send remains separately retryable.
        if (target === current.current) {
          setFailed(cameBack.get(target));
          if (latest.current.boxEmpty()) {
            setText(typed);
            editFiles(target, () => sentFiles);
            editSnippets(target, () => sentSnippets);
            if (before) requeueBefore.set(target, before);
          }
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
    setText(cursor.current < 0 ? beforeRecall.current : list[cursor.current]);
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
    const uploads = uploadAttachments(client, list, (edit) => editFiles(uid, edit), (added) => placeFiles(uid, added));
    area.current?.focus();
    await uploads;
  }

  useImperativeHandle(ref, () => ({
    attach: (f) => void attach(f),
    // The session's opening (or Reply) puts you here: a draft on its way still fills the box until you act in it.
    focus: () => offerFocus(area.current),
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
      send: () => void (!busy && (text.trim() || files.length || snippets.length) && submit()),
    },
    { client, voice: (w && features(w.host)?.voice) ?? 0 },
  );
  const { listening } = mic;

  // ---------- model / effort / mode chip

  const launch = useLaunch({ client, w, agent, onNotice, onSent, onSettingsOpen, onRelaunched });
  // The box's parts get the same callbacks from one key to the next (each calls the newest), so
  // typing draws the box, not its tray, chips, tiles, settings and buttons too.
  const boxEmpty = () => !text.trim() && !files.length && !snippets.length;
  const latest = useRef({ compose, onChange, removeFile, openFile, editSnippets, target, stop, recall, submit, boxEmpty });
  latest.current = { compose, onChange, removeFile, openFile, editSnippets, target, stop, recall, submit, boxEmpty };
  const onTrayEdit = useCallback((text: string, before?: string) => latest.current.compose(text, before), []);
  const onTrayChange = useCallback(() => latest.current.onChange?.(), []);
  const onRemoveFile = useCallback((id: number) => latest.current.removeFile(id), []);
  const onOpenFile = useCallback((id: number) => latest.current.openFile(id), []);
  const onSnippets = useCallback((edit: (list: Snippet[]) => Snippet[]) => latest.current.editSnippets(latest.current.target, edit), []);
  useLaunchPalette(launch, active && !!w);

  const empty = !text.trim() && !files.length && !snippets.length;
  // A long draft offers the larger editor (the app's 600 characters or 7 lines).
  const outgrown = !isShell && !chief && (text.length > OUTGROWN_CHARS || text.split('\n').length > OUTGROWN_LINES);
  const [editorOpen, setEditorOpen] = useState(false);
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
  const retryInBox = failed && files.every((file) => file.path) && combine(snippets, withAttachments(files, text)) === failed.text;
  const showStop = !isShell && working && empty && !justSent;
  const landing = outbox.some((o) => o.state === 'queued' || (Date.now() - o.at < 5000 && (o.state === 'sending' || o.state === 'sent'))) || !!w?.delivering;
  const queues = !isShell && (working || landing);
  const chiefName = chief ? w?.title || w?.name || 'Chief' : '';
  const actionLabel = isShell ? 'Run' : chief ? `${queues ? 'Queue for' : 'Send to'} ${chiefName}` : queues ? 'Queue' : 'Send';
  // What the box says while empty, the app's words: its keys only with a keyboard to press them.
  const mod = isMac() ? '⌘' : 'Ctrl+';
  const agentName = launch.preset?.name ?? 'the agent';
  const settingsShown = !chief && !isShell && hasSettings(launch);
  const hints = isShell
    ? ['Type a command…']
    : chief
      ? [`Message ${chiefName}`, '@ files']
    : compact
      ? queues ? ['Add to the queue', 'sent when it’s free'] : [`Message ${agentName}`, ...(settingsShown ? inForce(launch) : [])]
      : queues
        ? touchOnly
          ? ['Add to the queue', 'sent when it’s free']
          : (w?.queued ?? 0) > 0
            ? ['Add to the queue', '↵ on empty steers the next', `${mod}↵ sends now`, 'esc stops']
            : ['Add to the queue', 'sent when it’s free', `${mod}↵ sends now`, 'esc stops']
        : touchOnly
          ? [`Message ${agentName}`, ...(settingsShown ? inForce(launch) : [])]
          : [`Message ${agentName}`, ...(settingsShown ? inForce(launch) : []), '/ commands', '@ files'];
  const placeholder = fitting(hints, area.current?.clientWidth ?? 600);
  const onStop = useCallback(() => void latest.current.stop(), []);
  // The settings (and Commits) wait folded behind the grabber, the app's ComposerFloat: brought
  // out, they float over the conversation above the box, which doesn't move for them.
  const [commits, setCommits] = useState(0);
  // Read in this ah's own checkouts (server/review): what a session on a joined host has pushed is there too.
  const commitsHere = !chief && !isShell && !!w && works(REVIEW_THERE) && !!review;
  const hasTray = settingsShown || commits > 0;
  trayShown.current = { open: trayOpen, has: hasTray };
  const trayRef = useRef<HTMLDivElement>(null);
  useEffect(() => setTrayOpen(false), [target]);
  useEffect(() => {
    if (!trayOpen) return;
    // A picker or a sheet opened from it closes first.
    const busyTray = () => !!trayRef.current?.querySelector('[aria-expanded="true"]') || !!document.querySelector('dialog[open]');
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || busyTray()) return;
      e.preventDefault();
      e.stopPropagation();
      setTrayOpen(false);
    };
    const press = (e: PointerEvent) => {
      const at = e.target as Element | null;
      if (form.current?.contains(at) || at?.closest?.('dialog, .popover')) return;
      setTrayOpen(false);
    };
    window.addEventListener('keydown', key, true);
    window.addEventListener('pointerdown', press, true);
    return () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('pointerdown', press, true);
    };
  }, [trayOpen]);
  // + in the box's leading corner, on every width (the app's AttachMenu): the same element from key
  // to key (its items reach the newest recall).
  const addMenu = useMemo(
    () => (
        <Popover className="icon-btn composer-add" title="Add to message" label={<Icon name="plus" size={20} />} keepFocus menu="Add to message">
          {(close) => (
            <div className="picker composer-add-menu">
              <button type="button" role="menuitem" title={noFiles ?? undefined} aria-disabled={!!noFiles || undefined} onClick={() => { close(); if (noFiles) onNotice(noFiles); else fileInput.current?.click(); }}><Icon name="attach" size={20} /><span>{isShell ? 'Attach files (their paths go in)' : 'Attach files'}</span></button>
              {!isShell && !chief && <button type="button" role="menuitem" onClick={() => { close(); runCommand('command-palette'); }}><Icon name="commands" size={20} /><span>Actions</span></button>}
              <button type="button" role="menuitem" onClick={() => { close(); latest.current.recall(1); area.current?.focus({ preventScroll: true }); }}><Icon name="recall" size={20} /><span>Previous message</span>{!touchOnly && <kbd>↑</kbd>}</button>
              {cursor.current >= 0 && <button type="button" role="menuitem" onClick={() => { close(); cursor.current = -1; setText(beforeRecall.current); area.current?.focus({ preventScroll: true }); }}><Icon name="edit" size={20} /><span>Restore draft</span></button>}
            </div>
          )}
        </Popover>
      ),
    [isShell, chief, touchOnly, noFiles],
  );
  // The same element while what it shows is the same: typing doesn't draw it again.
  const sendButton = useMemo(
    () =>
      showStop ? (
        <Pressable className="send-btn stop" title="Interrupt the agent" aria-label="Stop" onClick={onStop}>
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
        <Pressable ref={sendBtn} type="submit" className="send-btn" aria-disabled={!canSend} aria-label={actionLabel} title={queues ? 'Queue after the current response' : actionLabel} onMouseDown={(e) => e.preventDefault()}>
          {/* The app's: Send's accent and height, with the word for what it does while the agent works. */}
          {queues && !empty && !chief ? (
            <span>Queue</span>
          ) : isShell ? (
            <span>Run</span>
          ) : (
            <Icon name="up" size={18} />
          )}
        </Pressable>
      ),
    [showStop, canSend, actionLabel, queues, empty, busy, isShell, chief, onStop, mic.writing, mic.armed],
  );

  return (
    <>
    {w && !chief && (
      <Suspense fallback={null}>
      <QueueTray
        key={target}
        ref={tray}
        slot={queueSlot}
        client={client}
        uid={target}
        queued={w.queued + w.unsent}
        heldReason={w.queueHeld?.reason}
        heldSince={w.queueHeld?.since}
        canResume={(features(w.host)?.resumeInPlace ?? 0) > 0}
        onChange={onTrayChange}
        onEdit={onTrayEdit}
      />
      </Suspense>
    )}
    <form
      ref={form}
      className={`composer ${!isShell && !chief ? 'message-box' : ''} ${compact ? 'mobile' : ''} ${isShell ? 'cmd' : ''} ${chief ? 'chief' : ''} ${listening ? 'listening' : ''} ${working && !isShell ? 'thinking' : ''}`}
      aria-label={isShell ? 'Command composer' : 'Message composer'}
      onSubmit={(e) => {
        e.preventDefault();
        // Still writing down what was said: Send goes once it's in (pressed again, it won't).
        if (mic.writing) mic.arm();
        else if (empty || busy) refused();
        else submit();
      }}
    >
      {failed && (
        <div className="failed-draft" role="status">
          <StateLabel label="failed" />
          {retryInBox ? <span>Message restored</span> : <bdi>{uploadSummary(failed.text)}</bdi>}
          <button type="button" className="btn" disabled={busy} onClick={() => {
            if (retryInBox) submit();
            else submit(false, undefined, { snippets: [], words: failed.text });
          }}>Retry</button>
          <button type="button" className="icon-btn" aria-label="Dismiss failed send" onClick={() => {
            dismissToast(failed.notice);
            cameBack.delete(target);
            setFailed(undefined);
          }}><Icon name="close" size={14} /></button>
        </div>
      )}
      {hasTray && !suggesting && (
        // A fine line at the box's top edge, centred, as a sheet's grabber (the app's).
        <button type="button" className="composer-grabber" aria-label={trayOpen ? 'Hide session settings' : 'Show session settings'} aria-expanded={trayOpen} title={trayOpen ? 'Hide session settings' : 'Model, effort and permissions'} onMouseDown={(e) => e.preventDefault()} onClick={() => setTrayOpen((o) => !o)}>
          <span />
        </button>
      )}
      {(settingsShown || commitsHere) && (
        // Mounted while folded, so the palette's Model and Effort still open their pickers in it (styles.css shows it then).
        <div ref={trayRef} role="group" aria-label="Session settings" className="composer-tray" data-open={trayOpen || undefined}>
          {settingsShown && <ComposerOptions launch={launch} compact={compact} active={active} />}
          {commitsHere && <CommitsChip client={client} uid={w!.uid} working={working} onCount={setCommits} />}
        </div>
      )}
      {suggesting && trigger && <SuggestList {...picker.list} items={suggestions} index={picker.index} kind={trigger.kind} onPick={picker.take} />}
      {draftSync.from && (
        <div className="composer-from" role="status">
          <Icon name="send" size={12} /> Continued from {draftSync.from}
        </div>
      )}
      {!isShell && <SnippetChips snippets={snippets} onChange={onSnippets} />}
      <AttachmentTiles files={files} onRemove={onRemoveFile} onOpen={onOpenFile} />
      <DictationHeard heard={mic.heard} />
      {/* The app's ComposerBox: + in the leading corner, the microphone and Send in the trailing
          one, the words between them; on the line in a box of one, on the last line in a taller one. */}
      <div className="composer-row">
        {addMenu}
        {/* A phone's box stays one slim line: its actions are in the + menu. */}
        {!isShell && !chief && !compact && (
          <>
            <Pressable className="icon-btn quick-action" aria-label="Actions" title="Actions" onClick={() => runCommand('command-palette')}>
              <Icon name="commands" size={18} />
            </Pressable>
            <Popover className="icon-btn recent-prompts" title="Recent prompts" label={<Icon name="recall" size={18} />} keepFocus menu="Recent prompts">
              {(close) => (
                <div className="picker prompt-list">
                  {recent.current.length === 0 && <p className="hint">Send a message to reuse it here.</p>}
                  {recent.current.slice(0, 12).map((message, i) => (
                    <button key={i} type="button" role="menuitem" onClick={() => {
                      close();
                      if (latest.current.boxEmpty()) compose(message);
                      else editSnippets(target, (list) => addSnippet(list, 'reuse', message));
                      area.current?.focus({ preventScroll: true });
                    }}><bdi>{uploadSummary(message)}</bdi></button>
                  ))}
                </div>
              )}
            </Popover>
          </>
        )}
        <div className="composer-input">
          {isShell && <span className="prompt-sign">➜</span>}
          <textarea
            ref={area}
            rows={1}
            className={`${chips.length ? 'has-mentions' : ''} ${fades}`.trim() || undefined}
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
              setText(e.target.value);
              cursor.current = -1;
              setCaret(e.target.selectionStart ?? e.target.value.length);
            }}
            onSelect={syncCaret}
            onScroll={fadeEdges}
            onClick={syncCaret}
            onKeyDown={(e) => {
              // Safari can report the final IME Enter as keyCode 229 after isComposing clears.
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              // The phone's Return is for paragraphs. Hardware keyboards retain Enter-to-send.
              if (touchOnly && e.key === 'Enter' && !e.metaKey && !e.ctrlKey) return;
              if (picker.onKey(e)) return;
              if (e.key === 'Escape' && !text && !files.length && !snippets.length && working && !isShell) {
                // Like the agent's own Esc: an empty composer stops the turn.
                e.preventDefault();
                stop();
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
                  if (!tray.current?.steerFirst()) refused();
                } else submit();
              } else if (e.key === 'ArrowUp' && (!text || cursor.current >= 0)) {
                e.preventDefault();
                recall(1);
              } else if (e.key === 'ArrowDown' && cursor.current >= 0) {
                e.preventDefault();
                recall(-1);
              }
            }}
            onPaste={pasteFiles(attach, isShell ? undefined : (pasted) => editSnippets(target, (list) => addSnippet(list, 'paste', pasted)))}
          />
          {outgrown && (
            <button type="button" className="composer-expand" aria-label="Open the message in a larger editor" title="Open the message in a larger editor" onClick={() => setEditorOpen(true)}>
              <Icon name="expand" size={13} />
            </button>
          )}
          {chips.length > 0 && <MentionLayer area={area} text={text} mentions={chips} onOpen={openChip} onRemove={dropMention} onMove={moveChip} />}
        </div>
        <div className="composer-actions">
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
    {preview && <FilePreview {...preview} onClose={() => setPreviewAt(null)} />}
    {editorOpen && (
      <Suspense fallback={null}>
        <DraftEditor
          text={text}
          onChange={(t) => setText(t)}
          canSend={canSend}
          onSend={() => {
            setEditorOpen(false);
            submit();
          }}
          onClose={() => {
            setEditorOpen(false);
            requestAnimationFrame(() => area.current?.focus());
          }}
        />
      </Suspense>
    )}
    </>
  );
});
