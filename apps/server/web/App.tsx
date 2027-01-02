import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { whenIdle } from './idle.ts';
import { beside, lazyPage, lazyRetry, quietly } from './hostReach.ts';
// In the page's first load: what it says is that nothing more can be fetched.
import { Reach } from './Reach.tsx';
import { withGuiStyles } from './gui/styles.ts';
import { HostFeaturesContext, HostPresetsContext, PresetsContext } from './ModelPicker.tsx';
import { JobsContext } from './asks.ts';
import { catalogOf } from './presets.ts';
import { ResumeContext } from './recent.ts';
import { CLIENT_ID, deviceName, waitForWindow, type HistoryItem, type SearchHit, type SendResult, type Preset, type State, type Win } from './api.ts';
import { useHosts } from './useHosts.ts';
import { Sidebar, type Page } from './Sidebar.tsx';
import { useSavedGroups, useSessionOrder, useSessionSort } from './groupOrder.ts';
import { sidebarOrder } from './sessionOrder.ts';
import { goesOnUnder, isRelaunching, UNLISTED, useRelaunches } from './relaunch.ts';
import { plainSpaces, useSpaces } from './spaces.ts';
import { look } from './agents.ts';
import { loadSpaces, occupied, saveSpaces, sendTo, switchTo, type Slot, type Spaces } from './workspaces.ts';
import { useTheme } from './useTheme.ts';
import { setOmarchyPalette } from './theme.ts';
import { focusPage } from './rove.ts';
import { FRESH_WINDOW, hasLegacy, isLegacyKey } from './sessionKeys.ts';


import { focusWhenThere } from './keepKeyboard.ts';
import { cycleKey } from './keyboard.ts';
import { Inbox, keepSearch, keptSearch, type InboxGroup, type InboxSearch } from './Inbox.tsx';
import { chosenProject, inboxProjects, inProject, storedProject } from './inboxProject.ts';
import { spacedHosts } from './spaceChoices.tsx';
import { Session } from './Session.tsx';
import { EndedSession } from './endedPage.ts';
import { HandoffContext, type Handoff } from './Handoff.tsx';
import { focusPaneNow, keepWriting } from './paneFocus.ts';
import { useLaterPanes } from './laterPanes.ts';
import { PaneFrames } from './paneFrames.tsx';
import { balanced, closeLeaf, isPick, pickKey, leaves, moveLeaf, swapLeaf, nudgeDivider, neighborPane, nodeAt, normalizeSplit, paneLeaves, parseLayout, replaceLeaf, splitLeaf, toggleSplit, type LayoutNode, type PaneDir, type Path } from './layout.ts';
import { lastCwd } from './lastCwd.ts';
import { onItsWayOut } from './letGo.ts';
import type { ForkTarget } from './ForkDialog.tsx';
import { WorktreesDialog } from './Branch.tsx';
import { pushSupport, registerWorker } from './notify.ts';
import { API_VERSION, askMovedOn } from './api.ts';
import { tellMovedOn, type MovedOn } from './movedOn.ts';
import { hostBehind } from './hostBehind.ts';
import { HOST_FILES, HOST_PAGES, MOVE_MACHINE, hitHost, machineNote, machinesOf, movesMachine, worksFor } from './machines.ts';
import { showError, showMissing } from './ask.tsx';
import { Coming } from './Coming.tsx';
import { partOf } from './part.tsx';
import { nameOf, refused, sawAll } from './askGuard.ts';
import { Icon } from './icons.tsx';
import { useFold } from './fold.ts';
import { EDGE, edgeGesture, landSwipe, ownBacks, setBackClaim } from './edges.ts';
import { Drag, project, settle } from './gesture.ts';
import { blockingMoves } from './touchMoves.ts';
import { refreshers } from './pull.ts';
import { useReading } from './reading.ts';
import { haptic } from './haptic.ts';
import { useSideSwipe } from './useSideSwipe.ts';
import { SessionActionsContext, type SessionActions } from './PressMenu.tsx';
import { Sheet } from './sheet.tsx';
import { trackViewport } from './viewport.ts';
import { calm, DUR, glide, SPRINGS, landOwed, transition, type Heading } from './motion.ts';
import { runCommand } from './shortcuts.ts';
import { statusWord, needsYou } from './status.ts';
import { useAnswersHere } from './answersHere.ts';
import { loadCommandViews, Shortcuts, shortcutTitle, useCommand, useCommandViews, usePaletteProvider } from './shortcuts.tsx';
import { TabBar, type Tab } from './TabBar.tsx';
import type { MenuEntry } from './AhMenu.tsx';
import { cutOff, errorText } from './errors.ts';
import { backToList, SECTION_NAMES, sectionHash, useSectionPart } from './settingsMenu.ts';
import { reviewHash } from './reviewCalls.ts';
import { ReviewContext } from './reviewContext.ts';
import { SessionInboxContext } from './sessionInbox.ts';
import { needsBeside } from './needsPlace.ts';
import { notesHere, withNotes, withNotesLater } from './notesLater.ts';
import { announce as say, prepareAnnouncements } from './announce.ts';
import { toast } from './toast.tsx';
import { bringBack } from './useDraftSync.ts';
import { onFull } from './words.ts';
import { useGoneAnswers } from './goneAnswers.ts';
import { AgentLogo } from './logos.tsx';
import { Pressable } from './Pressable.tsx';
import { handPlace, isSessionKey, readHash } from './place.ts';

/** The controls a finger slides along to pick (slide.ts): their direct child buttons are the segments. */
export const SLIDERS = '.seg, .seg-tabs, .view-toggle, .side-panel .tabs-scroll, .settings-nav';

// Pages and dialogs most visits never open load on first use.
const Workspace = lazyPage(() => import('./Workspace.tsx').then((m) => ({ default: m.Workspace })));
const Settings = lazyPage(() => import('./Settings.tsx').then((m) => ({ default: m.Settings })));
// New session and the switcher (⌘K): fetched once the page is idle, not in its first load, and drawn as
// soon as they're asked for, so the words typed right after their keys land in them.
const NewDialog = lazyPage(() => import('./NewDialog.tsx').then((m) => ({ default: m.NewDialog })));
const NewSpaceDialog = lazyRetry(() => import('./SpaceDialogs.tsx').then((m) => ({ default: m.NewSpaceDialog })));
const ReviewPage = lazyPage(() => import('./review/ReviewPage.tsx'));
const JobsView = lazyPage(() => import('./JobsView.tsx').then((m) => ({ default: m.JobsView })));
const Briefing = lazyPage(() => import('./Briefing.tsx').then((m) => ({ default: m.Briefing })));
const UsageView = lazyPage(() => import('./UsageView.tsx').then((m) => ({ default: m.UsageView })));
const NotesView = lazyPage(() => withGuiStyles(import('./NotesView.tsx')).then((m) => ({ default: m.NotesView })));
const ForkDialog = lazyRetry(() => import('./ForkDialog.tsx').then((m) => ({ default: m.ForkDialog })));
const MoveDialog = lazyRetry(() => import('./MoveDialog.tsx').then((m) => ({ default: m.MoveDialog })));
const SessionUsage = lazyRetry(() => import('./SessionUsage.tsx').then((m) => ({ default: m.SessionUsage })));
// Not needed at first paint: they load right after, off the critical path.
const creatingReview = beside(() => import('./CreatingReview.tsx'), (m) => m.CreatingReview);
const updateOffer = beside(() => import('./update.tsx'), (m) => m.UpdateOffer);
// With who needs you (attention.ts) in it, one part: WebKit never gets one that failed for want of another.
const nudges = beside(() => import('./Nudges.tsx'), (m) => m.Nudges);
// Only when something was shared to ah (the share target).
const ShareDialog = lazyRetry(() => import('./ShareDialog.tsx').then((m) => ({ default: m.ShareDialog })));
const Switcher = lazyPage(() => import('./Switcher.tsx').then((m) => ({ default: m.Switcher })));
/** The keys that follow the ones held down, once they've been held a moment. */
const WhichKey = partOf(() => import('./WhichKey.tsx').then((m) => m.WhichKey));
whenIdle(Switcher.fetch);
whenIdle(NewDialog.fetch);
// A session can end under your hands: what you'd written goes on in its page.
whenIdle(EndedSession.fetch);
// Split panes: once idle too, so the first split draws at once.
whenIdle(Workspace.fetch);
// The pages too, so the first visit to one isn't a blank page; not where data is being saved.
if (!(navigator as { connection?: { saveData?: boolean } }).connection?.saveData)
  whenIdle(() => {
    for (const page of [ReviewPage, NotesView, JobsView, UsageView, Settings]) page.fetch();
  });
const ChatSearchDialog = lazyRetry(() => import('./ChatHistory.tsx').then((m) => ({ default: m.ChatSearchDialog })));

/**
 * The split this window shows (NAV-11): each browser window keeps its own (sessionStorage), so a
 * second window doesn't rearrange the first. A new window starts from the last split left anywhere
 * on this device (F45: never another device's), unless it was opened from a session's row (a
 * ⌘-click, a middle click, Open in New Tab): that one shows the session alone.
 */
const LAYOUT = 'ah.layout.v1';
function readLayout(): string | null {
  try {
    const own = sessionStorage.getItem(LAYOUT);
    if (own) return own;
    const fresh = Number(localStorage.getItem(FRESH_WINDOW));
    localStorage.removeItem(FRESH_WINDOW);
    return Date.now() - fresh < 10_000 ? null : localStorage.getItem(LAYOUT);
  } catch {
    return null;
  }
}
function writeLayout(value: string | null) {
  for (const store of [() => sessionStorage, () => localStorage]) {
    try {
      if (value) store().setItem(LAYOUT, value);
      else store().removeItem(LAYOUT);
    } catch {}
  }
}

function scratchKey(): string | null {
  try {
    return localStorage.getItem('ah.scratch');
  } catch {
    return null;
  }
}

function useMedia(query: string) {
  const [match, setMatch] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const on = () => setMatch(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return match;
}

function stored<T extends string>(key: string, fallback: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      return (localStorage.getItem(key) as T) || fallback;
    } catch {
      return fallback;
    }
  });
  return [
    v,
    (next: T) => {
      setV(next);
      try {
        localStorage.setItem(key, next);
      } catch {}
    },
  ];
}

// URL hash: "#<uid>" (local session), "#<host>/<uid>" (peer session),
// "#interrupted" (the Inbox, where interrupted sessions are), "#sessions" (the Inbox, which
// took in the phone's Sessions tab), "#search" and "#history" (the Inbox searching: it
// took in Search, which had taken in History).
// "#security" still lands on settings, where Security lives now. Old links
// ("#@12", a tmux window id) still open: App upgrades them once windows are known.
const PAGES = ['briefing', 'settings', 'review', 'notes', 'jobs', 'usage'] as const;
/** The sidebar's pages, top to bottom (its sessions follow), so navigation knows which way it goes. */
const NAV_PAGES = ['inbox', 'briefing', 'review', 'notes', 'jobs', 'usage', 'settings'] as const;
/** Each page's name in the tab's title. */
const PAGE_TITLE: Record<string, string> = { inbox: 'Inbox', briefing: 'Briefing', review: 'Review', notes: 'Notes', jobs: 'Jobs', usage: 'Usage', settings: 'Settings' };
const sameRoute = (a: { page: Page; selected: string | null }, b: { page: Page; selected: string | null }) => a.page === b.page && a.selected === b.selected;

/** A link to New session (the home-screen icon's shortcut, manifest.webmanifest): the Inbox, starting one. */
function newLink(): boolean {
  return readHash(location.hash).path === 'new';
}

/** What was shared to ah (the manifest's share target, `/share?…`), taken off the address so a reload doesn't share it again. */
function takeShared(): string | null {
  if (location.pathname !== '/share') return null;
  const query = location.search;
  history.replaceState(history.state, '', '/' + location.hash);
  return query;
}

/** A link to Search or History: the Inbox, searching. */
function searchLink(): boolean {
  const { path } = readHash(location.hash);
  return path === 'search' || path === 'history';
}

// A session's own place rides after a "?" (#<key>?view=&panel=&m=, as the app writes it: web/place.ts).
function fromHash(): { page: Page; selected: string | null } {
  let h = readHash(location.hash).path;
  if (h === 'security' || h.startsWith('settings/')) h = 'settings';
  // Review keeps its own place after the page: #review/<stack>/<pr> (web/review/ReviewPage.tsx).
  if (h.startsWith('review/')) h = 'review';
  // Notes keep the open note after the page: #notes/<id> (web/NotesView.tsx).
  if (h.startsWith('notes/')) h = 'notes';
  // A notification about sessions a crash cut off (server/interruptions): their card is on the Inbox.
  if (h === 'interrupted' || h === 'sessions' || h === 'all') return { page: 'inbox', selected: null };
  if (searchLink() || newLink()) return { page: 'inbox', selected: null };
  if ((PAGES as readonly string[]).includes(h)) return { page: h as Page, selected: null };
  if (isSessionKey(h)) return { page: 'inbox', selected: h };
  return { page: 'inbox', selected: null };
}

/**
 * A link's place in the session it opens (its view, a panel, a message), handed to that
 * session: kept for it to take as it mounts, and announced for one already open.
 */
function handLinkPlace() {
  const { path, place } = readHash(location.hash);
  if (!isSessionKey(path) || !Object.keys(place).length) return;
  handPlace(path, place);
}

/** What a message held behind a screen in front of the agent's prompt waits for. */
const HELD: Record<NonNullable<SendResult['held']>, string> = {
  signin: "Your message goes in once you've signed in",
  trust: 'Your message goes in once the folder is trusted',
  setup: 'Your message goes in once the setup screen is answered',
  picker: 'Your message goes in once its question is answered',
};

const ASKS_ELSE = 'It’s asking something else now.';

export function App({ onLock }: { onLock: () => void }) {
  const [{ page, selected }, setRoute] = useState(fromHash);
  const [inboxGroup, setInboxGroup] = stored<InboxGroup>('ah.inboxGroup', 'status');
  // The Inbox's one project (web/inboxProject.ts), per device; '' is All Projects.
  const [inboxProject, setInboxProject] = stored<string>('ah.inboxProject', '');
  // `noteId`: started from that note, which then says so (SCR-8).
  const [creating, setCreating] = useState<{ cwd?: string; host?: string; /** The joined host `cwd` is on. */ machine?: string; prompt?: string; preset?: string; noteId?: string; spaceContext?: { name: string; host: string; chiefs: Win[] } } | null>(null);
  /** New Space, and the project it's made from. */
  const [making, setMaking] = useState<{ host?: string; project?: string } | null>(null);
  const [shared, setShared] = useState<string | null>(takeShared);
  const [forking, setForking] = useState<ForkTarget | null>(null);
  /** Move to another machine (or host): the session being moved, while its dialog is open. `copies`: a peer can have a copy of it. */
  const [moving, setMoving] = useState<{ ref: string; host: string; title: string; live: boolean; on?: string; copies: boolean } | null>(null);
  const moveSession = (w: Win) => setMoving({ ref: w.uid, host: w.host, title: w.title || w.name, live: true, on: w.runsOn?.id, copies: false });
  /** A conversation's usage, in its sheet (web/SessionUsage.tsx). */
  const [usageOf, setUsageOf] = useState<{ uid: string; host?: string; title: string } | null>(null);
  const [switching, setSwitching] = useState(false);
  const [palette, setPalette] = useState(false);
  /** Counts the times either was opened again as it was going: a new one each time. */
  const [again, setAgain] = useState(0);
  const [keymap, setKeymap] = useState(false);
  // The palette and the shortcut table load on demand (warmed when idle), drawn as soon as they are here.
  const noCommands = () => {
    setPalette(false);
    setKeymap(false);
  };
  const commandViews = useCommandViews(palette || keymap, () => (noCommands(), showMissing('Couldn’t open the commands')));
  const [inboxSearch, setInboxSearch] = useState<InboxSearch>(() => {
    const kept = keptSearch();
    return { open: searchLink() || kept.open, query: kept.query };
  });
  useEffect(() => keepSearch(inboxSearch), [inboxSearch]);
  const [focusSearch, setFocusSearch] = useState(0);
  const [pastChatJump, setPastChatJump] = useState<{ host: string; uid: string; msgId: number } | null>(null);
  const [dialog, setDialog] = useState<'worktrees' | null>(null);
  const [replyKey, setReplyKey] = useState(0);
  // Portrait phones, and a phone turned sideways: short, coarse, and still
  // narrower than an iPad. The same query is in web/styles.css. A sideways
  // phone is wider than 760px, but the desktop sidebar and modals don't fit
  // its height.
  const narrow = useMedia('(max-width: 760px), ((pointer: coarse) and (max-height: 500px) and (max-width: 1000px))');
  const touch = useMedia('(pointer: coarse)');
  // A link to Search puts the keyboard in the Inbox's field on a desktop, as Search's own page
  // did; a phone or iPad comes to look through the list, which its keyboard would cover.
  useEffect(() => {
    if (searchLink() && !touch && !narrow) setFocusSearch((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // What a closed page had written and not handed over is back where it was; a message it couldn't send, said
  // where its session isn't open.
  useEffect(() => {
    const look = () => document.visibilityState === 'visible' && void bringBack();
    const said = (e: Event) => {
      const { uid } = (e as CustomEvent<{ uid: string }>).detail;
      toast({ text: "A message wasn't sent", tone: 'error', action: { label: 'Open', run: () => void (location.hash = `#${uid}`) } });
    };
    void bringBack();
    document.addEventListener('visibilitychange', look);
    window.addEventListener('ah:not-sent', said);
    const off = onFull(() => toast({ text: "This browser can't keep what you write", detail: 'Until the host has it, it is only on this page: a reload loses it.', tone: 'error' }));
    return () => {
      document.removeEventListener('visibilitychange', look);
      window.removeEventListener('ah:not-sent', said);
      off();
    };
  }, []);
  // The page's live regions are there, empty, before anything is said into them (announce.ts).
  useEffect(prepareAnnouncements, []);
  // Too narrow to keep the sidebar beside the page, too wide for the phone's layout: an iPad in
  // portrait, a Stage Manager window, a narrow desktop window. The sidebar slides over the page
  // instead, as iPadOS apps' do (the same widths are in web/styles.css).
  // A foldable open like a book (iPhone Duo): the sidebar is the left page and the page the right
  // one, as the app's split follows the fold, instead of sliding over at this width.
  const fold = useFold();
  const book = fold?.axis === 'x' && !narrow;
  const tight = useMedia('(min-width: 761px) and (max-width: 1099px)') && !narrow && !book;
  const [sideOver, setSideOver] = useState(false);
  useEffect(() => {
    if (!tight) setSideOver(false);
  }, [tight]);
  const [sideOpen, setSideOpen] = useState(() => {
    try {
      return localStorage.getItem('ah.side') !== '0';
    } catch {
      return true;
    }
  });
  // A stored one-pane layout is not a split. Remember its session so the first paint can open it.
  const resumeSolo = useRef<string | null>(null);
  // Split layout is device-local (F45): a 32" arrangement never follows you to a phone.
  const [layout, setLayoutState] = useState<LayoutNode | null>(() => {
    try {
      const parsed = parseLayout(JSON.parse(readLayout() ?? 'null'));
      const split = normalizeSplit(parsed);
      // Panes are up as the page opens: their code is asked for now, not once the page is idle.
      if (split) Workspace.fetch();
      if (parsed && !split) resumeSolo.current = paneLeaves(parsed)[0]?.sessionKey ?? null;
      return split;
    } catch {
      return null;
    }
  });
  const [focusPath, setFocusPath] = useState<Path | null>(null);
  // Only a page that opens with a split can have one before the panes' code is here: their frames show meanwhile. Any
  // other split is asked for through `later` (laterPanes.ts). Missing for good, the split gives way to one of its sessions.
  const [, panesCame] = useState(false);
  const withoutPanes = useRef(() => {});
  withoutPanes.current = () => {
    if (!layout) return;
    const keys = paneLeaves(layout).map((p) => p.sessionKey);
    setLayoutState(null);
    setFocusPath(null);
    go({ selected: keys.find((key) => state?.windows.some((w) => w.key === key)) ?? null }, { history: 'replace', still: true });
    showMissing('Couldn’t open the split');
  };
  useEffect(() => {
    if (layout && !Workspace.here()) Workspace.wait().then(() => panesCame(true), () => withoutPanes.current());
  }, []);
  // The single session a split was just made from, so its pane grows out of the full view.
  const splitOrigin = useRef<string | null>(null);
  /** The session open last, which a note opened as a pane goes beside. */
  const lastSession = useRef<string | null>(null);
  if (selected) lastSession.current = selected;
  // Where the last pane of a closing split was, so the single view can grow out of it.
  const collapseFrom = useRef<DOMRect | null>(null);
  const reorders = useRef<Record<string, Promise<unknown>[]>>({});
  useLayoutEffect(() => {
    const from = collapseFrom.current;
    const main = document.querySelector<HTMLElement>('.main');
    collapseFrom.current = null;
    if (!from || !main) return;
    const to = main.getBoundingClientRect();
    glide(main, { x: from.left, y: from.top, w: from.width, h: from.height }, { x: to.left, y: to.top, w: to.width, h: to.height });
  });
  const [zoom, setZoom] = useState(false);
  // Hyprland-style submaps: while one is on, it owns the keyboard (Esc leaves).
  const [submap, setSubmap] = useState<null | 'resize' | 'pane'>(null);
  const [scratch, setScratch] = useState(false);
  // Ctrl+Enter / Pane mode o / Open as a new pane: the switcher tiles instead of navigating.
  const [switchTile, setSwitchTile] = useState(false);
  const notSwitching = () => {
    setSwitching(false);
    setSwitchTile(false);
  };
  const focused = layout ? nodeAt(layout, focusPath ?? []) : null;
  // A chooser pane (layout.ts PICK) holds no session yet.
  const focusKey = focused?.type === 'session' && !isPick(focused.sessionKey) ? focused.sessionKey : null;
  // Every pane on screen, so the sidebar can mark them all (split view shows several at once).
  const visibleKeys = layout ? leaves(layout) : selected ? [selected] : [];
  const pushActive = useRef(false);
  // Who needs you, and how you're told (attention.ts): loaded just after the page. The list it
  // first sees is its first look, which tells nothing.
  const attention = useRef<Pick<typeof import('./Nudges.tsx'), 'observe' | 'showing'> | null>(null);
  const lastState = useRef<State | null>(null);

  const { state, error, refresh, clientFor, hostState, hide } = useHosts((s: State) => {
    lastState.current = s;
    attention.current?.observe(s);
  });
  const jobsHere = useMemo(() => (state ? { host: state.hostname, jobs: state.jobs ?? undefined } : null), [state?.hostname, state?.jobs]);
  // Notes (web/notes.ts) live on this page's host; the stream's cursor says when to pull.
  const notesOn = (state?.features?.notes ?? 0) > 0;
  /** A session started from a note: the note says so, here at once and on the host when it keeps notes' sessions (SCR-8). */
  function noteStarted(noteId: string, host: string, uid: string) {
    if (!state) return;
    withNotes(({ notesBook, noteTitle }) => {
      const book = notesBook();
      const note = book.get(noteId);
      if (!note) return;
      const title = hostState(host)?.windows.find((w) => w.uid === uid)?.title ?? noteTitle(note);
      book.recordSession(noteId, { uid, host, title, via: 'start', at: Math.floor(Date.now() / 1000) });
      if (note.revision > 0 && (state.features?.notes ?? 0) >= 2) {
        void clientFor(state.hostname)
          .noteSession(noteId, host === state.hostname ? { uid } : { uid, host, title })
          .then((dto) => book.merge(dto))
          .catch(() => {});
      }
    });
  }
  useEffect(() => {
    if (notesOn) withNotesLater((m) => m.notesBook().heard(lastState.current?.notes));
  }, [notesOn, state?.notes?.cursor]);
  const savedGroups = useSavedGroups((state?.hosts.length ?? 0) > 1);
  // The sidebar's order (Sort sessions): the next and previous session walk it as it's drawn.
  const sessionSort = useSessionSort();
  const sessionOrder = useSessionOrder();
  // Sessions are keyed by their uid, which survives resume and tmux restarts (a window id does not).
  const keyFor = (host: string, uid: string) => (host === state?.hostname ? uid : `${host}/${uid}`);
  /** A session that ended, by key: it stays on screen with Resume instead of disappearing. */
  /** Terminate optimistically: the session leaves the UI now and comes back if tmux refuses. */
  const terminate = (w: Win) => {
    hide(w.key, true);
    clientFor(w.host)
      .kill(w.uid)
      .then(
        () => refresh(w.host),
        (e) => {
          hide(w.key, false);
          showError(e, "Couldn't terminate");
        },
      );
  };
  useGoneAnswers(state, clientFor);
  const endedFor = (key: string | null) => (key && state?.history.find((h) => h.kind === 'ended' && keyFor(h.host, h.ref) === key)) || null;

  function toggleSide() {
    if (tight) return setSideOver((v) => !v);
    setSideOpen((v) => {
      try {
        localStorage.setItem('ah.side', v ? '0' : '1');
      } catch {}
      return !v;
    });
  }

  function setLayout(next: LayoutNode | null) {
    splitOrigin.current = null;
    // Closing the second-to-last pane leaves one session. That is the normal view, not a split of one.
    const split = normalizeSplit(next);
    setLayoutState(split);
    if (!split) {
      setFocusPath(null);
      // A lone chooser is no session to grow into: the split simply ends.
      const solo = next ? paneLeaves(next).filter((p) => !isPick(p.sessionKey)) : [];
      if (solo.length === 1) {
        // The last pane grows into the full view, from where it sat.
        const at = document.querySelector(`.ws-root.tiled > .pane[data-tile="${CSS.escape(solo[0].sessionKey)}#0"]`);
        collapseFrom.current = at?.getBoundingClientRect() ?? null;
        go({ selected: solo[0].sessionKey }, { still: !!at, history: 'replace' });
      } else if (next && !solo.length) go({ selected: null }, { history: 'replace' }); // only a chooser was left
    } else {
      const at = focusPath ? nodeAt(split, focusPath) : null;
      if (at?.type === 'split') setFocusPath([...focusPath!, ...paneLeaves(at)[0].path]);
      else if (!at) setFocusPath(paneLeaves(split)[0].path);
    }
    try {
      writeLayout(split ? JSON.stringify(split) : null);
    } catch {}
  }

  /**
   * Navigate. A new place is a browser history entry, so Back (the browser's,
   * a mouse's, Alt+←, Android's) walks back through pages and sessions; fixing
   * up the current place (an upgraded link) replaces it, and a popstate has
   * already moved the URL.
   */
  const going = useRef({ page, selected });
  const creatingNow = useRef(creating);
  creatingNow.current = creating;
  const layoutNow = useRef(layout);
  layoutNow.current = layout;
  const paneNow = useRef(focusPath);
  paneNow.current = focusPath;
  /**
   * For what takes a while to come: asked here, it says later whether you're still there, with nothing opened
   * over it since. In a split that's the same pane of the same panes, unless what comes knows its own (`anyPane`).
   */
  function fromHere(anyPane = false) {
    const at = going.current;
    const over = creatingNow.current;
    const [split, pane] = [layoutNow.current, paneNow.current?.join('/')];
    const samePane = () => layoutNow.current === split && paneNow.current?.join('/') === pane;
    return () => sameRoute(going.current, at) && creatingNow.current === over && (anyPane || samePane());
  }
  /** New session over whatever is there: one open by then is set aside with what's in it (NewDialog.tsx). */
  const openAnew = (next: typeof creating) => {
    flushSync(() => setCreating(null));
    setCreating(next);
  };
  /**
   * New session with a first message from `w`. When that has to be put together first, it opens for whoever is still
   * there; gone elsewhere, a notice says it's ready, and opens it.
   */
  async function startWith(w: Win, prompt: string | Promise<string>, preset?: string) {
    const still = fromHere();
    const about = { cwd: w.projectPath, host: w.host, prompt: await prompt, preset };
    if (still()) return setCreating(about);
    const run = () => openAnew(about);
    toast({ text: `Ready to continue${preset ? ` in ${look(preset).name}` : ''}`, detail: w.title, ms: 10_000, action: { label: 'Open', run } });
  }
  /** New session gives way to where you go. What was typed and chosen in it is there when it opens again (NewDialog.tsx). */
  const leaveNew = (open: typeof creating) => setCreating((now) => (now === open ? null : now));
  function go(next: { page?: Page; selected?: string | null }, how: { still?: boolean; history?: 'push' | 'replace' | 'none'; path?: string; /** Whether it leaves New session, which stands over the page: going somewhere does (even to the page under it), setting the address right doesn't. */ leaves?: boolean } = {}) {
    // From where navigation has got to, drawn or not: a switch still on its way counts.
    const { page, selected } = going.current;
    const route = { page: next.page ?? page, selected: next.selected === undefined ? selected : next.selected };
    going.current = route;
    const hash = route.selected ?? (route.page === 'inbox' ? '' : (how.path ?? route.page));
    const mode = how.history ?? (sameRoute(route, { page, selected }) ? 'replace' : 'push');
    const url = hash ? `#${hash}` : location.pathname;
    if (mode === 'push') history.pushState({ ah: route, back: { page, selected } }, '', url);
    else if (mode === 'replace') history.replaceState({ ...history.state, ah: route }, '', url);
    const land = () => {
      setRoute(route);
      // Only the one open now: a link may open another before this lands.
      if (how.leaves ?? !how.history) leaveNew(creating);
    };
    // A phone's Settings is a sheet that rises over the page (sheet.tsx), not a page to fade to.
    const sheet = narrow && (route.page === 'settings') !== (page === 'settings');
    if (how.still || sheet || (route.page === page && route.selected === selected)) {
      landOwed();
      land();
    } else {
      const { selected: to } = route;
      attention.current?.showing(!to ? [] : layout && leaves(layout).includes(to) ? leaves(layout) : [to]);
      transition(land, heading(route));
    }
  }
  /**
   * A view's own Back (the chevron, an edge swipe, closing Settings): the
   * browser's Back when it leads to the same place, so the two never disagree
   * and Forward still works; otherwise a replacing step to that place.
   */
  function goBack(to: { page?: Page; selected?: string | null }, how: { still?: boolean } = {}) {
    const target = { page: to.page ?? page, selected: to.selected === undefined ? selected : to.selected };
    // A Back a swipe has already carried off (backSwipe.ts) lands without a second animation.
    if (edgeGesture()) how = { ...how, still: true };
    const prev = history.state?.back as { page: Page; selected: string | null } | undefined;
    if (prev && sameRoute(prev, target)) {
      // A still step (a swipe that has already carried the view off) lands now: the
      // popstate comes a beat later (longer on iOS), and the old view would be back in between.
      if (how.still) {
        landOwed();
        setRoute((going.current = target));
      }
      popStill.current = !!how.still;
      // A Settings section opened from its list sits on the list's entry (settingsMenu.ts): past both.
      history.go(history.state?.section ? -2 : -1);
    } else go(target, { ...how, history: 'replace' });
  }
  const popStill = useRef(false);
  const goRef = useRef(go);
  goRef.current = go;
  /** A page reached by a link or Back leaves the split, as picking it in the sidebar does (showPage). */
  const leaveSplitRef = useRef(() => {});
  leaveSplitRef.current = () => {
    if (!layout) return;
    setLayout(null);
    setFocusPath(null);
  };
  // The sidebar lists the chosen Space's sessions, or all of them; what walks the list walks those. Until its host
  // has listed its Spaces, a session in it says it is there: else the list came whole and then narrowed.
  const madeSpaces = useSpaces(state, clientFor);
  const madeHere = madeSpaces.lists.filter((l) => l.host === state?.hostname).flatMap((l) => l.list.spaces.map((s) => s.name));
  const spaced = state ? spacedHosts(state, hostState) : new Set<string>();
  const sideProjects = state ? inboxProjects(state.windows, state.history, plainSpaces(madeSpaces.lists), spaced) : [];
  const sideSpace = state ? chosenProject(inboxProject, sideProjects, (p) => !madeSpaces.lists.some((l) => l.host === p.host) && state.windows.some((w) => inProject(w, p, spaced))) : null;
  const sideWindows = () => (state?.windows ?? []).filter((w) => inProject(w, sideSpace, spaced));
  /** Where the next view sits relative to this one: further down the sidebar, or deeper on a phone. */
  function heading(to: { page: Page; selected: string | null }): Heading | null {
    if (narrow) return to.selected && !selected ? 'push' : !to.selected && selected ? 'pop' : null;
    const keys = sidebarOrder(sideWindows(), (state?.hosts.length ?? 0) > 1, savedGroups, sessionSort, sessionOrder).map((w) => w.key);
    const place = (r: { page: Page; selected: string | null }) => {
      if (r.selected) return keys.includes(r.selected) ? NAV_PAGES.length + keys.indexOf(r.selected) : -1;
      return NAV_PAGES.indexOf(r.page as (typeof NAV_PAGES)[number]);
    };
    const from = place({ page, selected });
    const next = place(to);
    return from < 0 || next < 0 || from === next ? null : next > from ? 'down' : 'up';
  }
  const open = (key: string | null) => {
    // In split view the sidebar points the focused pane at the session (F46);
    // otherwise it navigates the single view.
    if (layout && key) {
      leaveNew(creating);
      // Already in a pane: go there. Two viewers of one session fight over its size.
      const shown = paneLeaves(layout).find((p) => p.sessionKey === key);
      if (shown) {
        focusPaneNow(shown.path.join('/'));
        setFocusPath(shown.path);
        return;
      }
      const target = focused?.type === 'session' && focusPath ? focusPath : paneLeaves(layout)[0]?.path;
      if (target) {
        setLayout(replaceLeaf(layout, target, key));
        setFocusPath(target);
        return;
      }
    }
    go({ selected: key });
  };

  /** Alt+Up/Down steps through sessions in sidebar paint order, from any view. */
  const cycleSession = (dir: -1 | 1) => {
    const keys = sidebarOrder(sideWindows(), (state?.hosts.length ?? 0) > 1, savedGroups, sessionSort, sessionOrder).map((w) => w.key);
    const next = cycleKey(keys, focusKey ?? selected, dir);
    if (next) open(next);
  };

  const showPage = (p: Page) => {
    setLayout(null);
    setFocusPath(null);
    go({ page: p, selected: null });
  };
  /** A stack under review, or one of its layers (Inbox cards, session banners). */
  const openReview = (stack: string, pr?: number | null) => {
    const path = reviewHash(stack, pr);
    if (page === 'review' && !selected) {
      // Review already shows: a new place inside it, which it hears as a popstate.
      history.pushState({ ah: { page: 'review', selected: null }, back: { page: 'review', selected: null } }, '', `#${path}`);
      window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
      return;
    }
    setLayout(null);
    setFocusPath(null);
    go({ page: 'review', selected: null }, { path });
  };

  /** A note on the Notes page (the palette, New note). */
  const openNote = (id: string, o: { focus?: boolean } = {}) => {
    const path = `notes/${id}`;
    if (page === 'notes' && !selected) {
      history.pushState({ ah: { page: 'notes', selected: null }, back: { page: 'notes', selected: null } }, '', `#${path}`);
      window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
    } else {
      setLayout(null);
      setFocusPath(null);
      go({ page: 'notes', selected: null }, { path });
    }
    if (o.focus) focusWhenThere('.note-text', 350);
  };
  const openNoteRef = useRef(openNote);
  openNoteRef.current = openNote;

  const focusPane = (dir: PaneDir) => {
    if (!layout) return;
    const from = focusPath ?? paneLeaves(layout)[0]?.path ?? [];
    const next = neighborPane(layout, from, dir);
    if (!next) return;
    focusPaneNow(next.join('/'));
    setFocusPath(next);
  };

  const movePane = (dir: PaneDir) => {
    if (!layout) return;
    const from = focusPath ?? paneLeaves(layout)[0]?.path ?? [];
    const next = moveLeaf(layout, from, dir);
    setLayout(next.layout);
    setFocusPath(next.path);
  };

  /** Trade places with the pane that way; the focus goes with the session that moved. */
  const swapPane = (dir: PaneDir) => {
    if (!layout) return;
    const next = swapLeaf(layout, focusPath ?? paneLeaves(layout)[0]?.path ?? [], dir);
    setLayout(next.layout);
    setFocusPath(next.path);
    focusPaneNow(next.path.join('/'));
  };

  /** The next or previous pane in reading order, wrapping around. */
  const cyclePane = (step: 1 | -1) => {
    if (!layout) return;
    const paths = paneLeaves(layout).map((p) => p.path);
    const at = paths.findIndex((p) => p.join('/') === focusPath?.join('/'));
    const next = paths[(Math.max(0, at) + step + paths.length) % paths.length];
    focusPaneNow(next.join('/'));
    setFocusPath(next);
  };

  /** A new pane on the focused one's left or above it (the single session's, outside a split): a chooser, which takes the focus. */
  const splitBefore = (dir: 'horizontal' | 'vertical') => {
    if (layout) {
      const at = focusPath ?? paneLeaves(layout)[0]?.path ?? [];
      setZoom(false);
      setLayout(splitLeaf(layout, at, dir, pickKey(), 'before'));
      setFocusPath([...at, 'first']);
    } else if (selected) splitFrom(selected, dir === 'horizontal' ? 'right' : 'below', undefined, true);
  };

  const flipSplit = () => {
    if (!layout) return;
    const from = focusPath ?? paneLeaves(layout)[0]?.path ?? [];
    setLayout(toggleSplit(layout, from));
  };

  const exitSplit = () => {
    setLayout(null);
    setFocusPath(null);
  };

  const splitOpen = !!layout && paneLeaves(layout).length > 1;
  useCommand('command-palette', () => (palette && onItsWayOut('.palette-tree') ? setAgain(again + 1) : setPalette((v) => !v)));
  useCommand('switcher', () => (switching && onItsWayOut('.switcher:not(.palette-tree)') ? setAgain(again + 1) : setSwitching((v) => !v)));
  useCommand('new-session', () => setCreating({}));
  useCommand('new-project', () => setMaking({}));
  // A phone has no sidebar; toggling it there would only flip the desktop's setting.
  useCommand('toggle-sidebar', toggleSide, !narrow);
  useCommand('cycle-prev', () => cycleSession(-1));
  useCommand('cycle-next', () => cycleSession(1));
  useCommand('go-inbox', () => showPage('inbox'));
  useCommand('go-review', () => showPage('review'));
  useCommand('go-jobs', () => showPage('jobs'));
  useCommand('go-usage', () => showPage('usage'));
  useCommand('go-notes', () => showPage('notes'), notesOn);
  useCommand(
    'new-note',
    () => {
      // Asked for before the notes are here: their page at once, and the note in it as they come, if that's still where you are.
      const asked = !notesHere();
      if (asked) showPage('notes');
      withNotes(
        (m) => (!asked || readHash(location.hash).path === 'notes') && openNoteRef.current(m.notesBook().create().id, { focus: true }),
        () => showMissing('Couldn’t open a new note'),
      );
    },
    notesOn,
  );
  useCommand('go-settings', () => showPage('settings'));
  // Search is the Inbox's field: the command shows the Inbox and puts the keyboard there.
  useCommand('go-search', () => {
    showPage('inbox');
    setInboxSearch((s) => ({ ...s, open: true }));
    setFocusSearch((n) => n + 1);
  });
  useCommand('worktrees', () => setDialog('worktrees'));
  useCommand('show-shortcuts', () => setKeymap(true));
  useCommand('reload-page', () => window.location.reload());
  useCommand('focus-pane-left', () => focusPane('left'), splitOpen);
  useCommand('focus-pane-right', () => focusPane('right'), splitOpen);
  useCommand('focus-pane-up', () => focusPane('up'), splitOpen);
  useCommand('focus-pane-down', () => focusPane('down'), splitOpen);
  useCommand('move-pane-left', () => movePane('left'), splitOpen);
  useCommand('move-pane-right', () => movePane('right'), splitOpen);
  useCommand('move-pane-up', () => movePane('up'), splitOpen);
  useCommand('move-pane-down', () => movePane('down'), splitOpen);
  useCommand('toggle-split', flipSplit, splitOpen);
  useCommand('swap-pane-left', () => swapPane('left'), splitOpen);
  useCommand('swap-pane-right', () => swapPane('right'), splitOpen);
  useCommand('swap-pane-up', () => swapPane('up'), splitOpen);
  useCommand('swap-pane-down', () => swapPane('down'), splitOpen);
  useCommand('focus-pane-next', () => cyclePane(1), splitOpen);
  useCommand('focus-pane-prev', () => cyclePane(-1), splitOpen);
  useCommand('balance-panes', () => layout && setLayout(balanced(layout)), splitOpen);
  // A phone has no room for panes beside each other.
  useCommand('split-left', () => splitBefore('horizontal'), !!layout || (!!selected && !narrow));
  useCommand('split-above', () => splitBefore('vertical'), !!layout || (!!selected && !narrow));
  useCommand('exit-split', exitSplit, !!layout);
  // A chooser pane holds no session, so nothing in it answers the pane commands a session
  // does: split, close (and pane mode's v, s, x) act on it here instead of doing nothing.
  const chooserFocused = !!layout && focused?.type === 'session' && isPick(focused.sessionKey);
  const splitChooser = (dir: 'horizontal' | 'vertical') => {
    if (!layout || !focusPath) return;
    setLayout(splitLeaf(layout, focusPath, dir, pickKey()));
    setFocusPath([...focusPath, 'second']);
  };
  useCommand('split-right', () => splitChooser('horizontal'), chooserFocused);
  useCommand('split-below', () => splitChooser('vertical'), chooserFocused);
  useCommand('close-pane', () => layout && focusPath && setLayout(closeLeaf(layout, focusPath)), chooserFocused);

  // Workspaces 1–9 (workspaces.ts): Alt+N goes there, Alt+Shift+N sends the focused session.
  const [spaces, setSpacesState] = useState(loadSpaces);
  const setSpaces = (next: Spaces) => {
    setSpacesState(next);
    saveSpaces(next);
  };
  const later = useLaterPanes(Workspace, !!layout, `${page} ${selected} ${spaces.current}`);
  /** As they are when a message's Open is pressed, not when it came up. */
  const lateRef = useRef({ switchWorkspace: (_: number) => {}, openNoteAsPane });
  const nowSlot = (): Slot => ({ layout, selected: layout ? null : selected });
  const showSlot = (slot: Slot, how: { still?: boolean } = {}) => {
    setZoom(false);
    setLayout(slot.layout);
    if (!slot.layout) go({ page: 'inbox', selected: slot.selected }, how);
  };
  const switchWorkspace = (n: number) => {
    if (n === spaces.current) return later.drop();
    const r = switchTo(spaces, n, nowSlot());
    const show = () => {
      transition(() => {
        setSpaces(r.spaces);
        showSlot(r.show, { still: true });
      }, n > spaces.current ? 'next' : 'prev');
      // The sidebar's workspace row and the slide already say where you are; only a
      // collapsed sidebar leaves the number unsaid.
      if (!sideOpen || narrow) flash(`Workspace ${n}`);
    };
    if (!r.show.layout) return show();
    later.ask({ what: `workspace ${n}`, says: `Opening workspace ${n}…`, ready: { says: `Workspace ${n} is ready`, go: () => lateRef.current.switchWorkspace(n) }, run: show });
  };
  lateRef.current = { switchWorkspace, openNoteAsPane };
  const sendToWorkspace = (n: number) => {
    const key = layout ? focusKey : selected;
    if (!key || n === spaces.current) return;
    const r = sendTo(spaces, n, key, nowSlot(), layout ? (focusPath ?? paneLeaves(layout)[0]?.path ?? null) : null);
    transition(() => {
      setSpaces(r.spaces);
      showSlot(r.show, { still: true });
    }, n > spaces.current ? 'next' : 'prev');
    flash(`Sent to workspace ${n}`);
  };
  for (const d of [1, 2, 3, 4, 5, 6, 7, 8, 9] as const) {
    // Fixed count and order, so these hooks are stable across renders.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useCommand(`workspace-${d}`, () => switchWorkspace(d));
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useCommand(`to-workspace-${d}`, () => sendToWorkspace(d), !!(layout ? focusKey : selected));
  }

  // Hyprland-style resizing. In a split the nearest divider moves; in a single
  // session the side panel's edge does (Session listens for ah:resize-panel).
  const nudge = (dir: PaneDir, big = false) => {
    if (layout && splitOpen && !zoom) {
      const from = focusPath ?? paneLeaves(layout)[0]?.path ?? [];
      setLayout(nudgeDivider(layout, from, dir, big ? 0.15 : 0.05));
    } else if (dir === 'left' || dir === 'right') {
      // The panel's left edge moves with the arrow: ← widens it, → narrows it.
      window.dispatchEvent(new CustomEvent('ah:resize-panel', { detail: (dir === 'left' ? -1 : 1) * (big ? 120 : 40) }));
    }
  };
  useCommand('resize-left', () => nudge('left'), !!selected || splitOpen);
  useCommand('resize-right', () => nudge('right'), !!selected || splitOpen);
  useCommand('resize-up', () => nudge('up'), splitOpen);
  useCommand('resize-down', () => nudge('down'), splitOpen);
  useCommand('resize-mode', () => setSubmap('resize'), !!selected || splitOpen);
  useCommand('pane-mode', () => setSubmap('pane'), !!selected || !!layout);
  useCommand('maximize-pane', () => setZoom((z) => !z), splitOpen && !narrow);
  // Replace pane: in a split the pane turns into its chooser (Session handles that);
  // in the single view it is the switcher.
  useCommand('replace-pane', () => setSwitching(true), !!selected && !layout);
  useCommand('open-in-pane', () => {
    setSwitchTile(true);
    setSwitching(true);
  }, !!selected || !!layout);
  useCommand('scratchpad', () => void toggleScratch());
  // Before it's painted: chosen in the palette, a timer turns it on, and the first key an effect missed would reach what's behind.
  useLayoutEffect(() => {
    if (!submap) return;
    const DIRS: Record<string, PaneDir> = { arrowleft: 'left', arrowright: 'right', arrowup: 'up', arrowdown: 'down', h: 'left', l: 'right', k: 'up', j: 'down' };
    const key = (e: KeyboardEvent) => {
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
      // A chord (the switcher, the palette, New session) ends the mode and goes through, so
      // the dialog it opens gets the keyboard instead of a mode still listening behind it.
      if (e.ctrlKey || e.metaKey) return setSubmap(null);
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape' || e.key === 'Enter') return setSubmap(null);
      const dir = DIRS[e.key.toLowerCase()];
      if (submap === 'resize') {
        if (dir) nudge(dir, e.shiftKey);
        else setSubmap(null);
        return;
      }
      // Pane mode: stays on for focus, move and resize; actions that open something leave it.
      if (dir) return e.shiftKey ? movePane(dir) : focusPane(dir);
      const digit = /^Digit([1-9])$/.exec(e.code)?.[1];
      if (digit) {
        setSubmap(null);
        return e.shiftKey ? sendToWorkspace(Number(digit)) : switchWorkspace(Number(digit));
      }
      const leave = (fn: () => void) => {
        setSubmap(null);
        fn();
      };
      switch (e.key.toLowerCase()) {
        case 'v':
          return runCommand('split-right');
        case 's':
          return runCommand('split-below');
        case 'x':
          return runCommand('close-pane');
        case 'p':
          return leave(() => runCommand('replace-pane'));
        case 'f':
          return setZoom((z) => !z);
        case 't':
          return flipSplit();
        case 'r':
          return setSubmap('resize');
        case 'o':
          return leave(() => {
            setSwitchTile(true);
            setSwitching(true);
          });
        case 'n':
          return leave(() => setCreating({}));
        case '`':
          return leave(() => void toggleScratch());
      }
      // Any other key ends it, as resize mode does: a mode you forgot about never eats typing.
      setSubmap(null);
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });

  /** Dwindle-style: a new pane splits the focused one along its longer side. */
  const autoDir = (): 'right' | 'below' => {
    const r = (document.querySelector('.ws-root .pane.focused') ?? document.querySelector('.main'))?.getBoundingClientRect();
    return !r || r.width >= r.height * 1.1 ? 'right' : 'below';
  };
  function openTile(key: string) {
    const dir = autoDir();
    if (layout) {
      const at = focusPath ?? paneLeaves(layout)[0]?.path ?? [];
      setZoom(false);
      setLayout(splitLeaf(layout, at, dir === 'right' ? 'horizontal' : 'vertical', key));
      setFocusPath([...at, 'second']);
    } else if (selected && selected !== key) {
      splitFrom(selected, dir, key, false, true);
    } else open(key);
  }

  // The scratchpad: one shell of its own, shown floating over everything.
  async function toggleScratch() {
    if (scratch) {
      setScratch(false);
      // The keyboard goes back to whatever the scratchpad floated over.
      requestAnimationFrame(() => requestAnimationFrame(() => runCommand('focus-main')));
      return;
    }
    if (!state) return;
    let key: string | null = null;
    try {
      key = localStorage.getItem('ah.scratch');
    } catch {}
    if (!key || !state.windows.some((w) => w.key === key)) {
      const host = state.hostname;
      const still = fromHere();
      try {
        const out = await clientFor(host).create({ preset: 'shell', cwd: '~', session: state.defaultSession, label: 'scratch', resume: false });
        await waitForWindow(() => refresh(host), { id: out.id, uid: out.uid });
        key = keyFor(host, out.uid);
        localStorage.setItem('ah.scratch', key);
        // Gone elsewhere: it's there for the next press.
        if (!still()) return;
      } catch (e) {
        return showError(e, "Couldn't start the scratchpad shell");
      }
    }
    setScratch(true);
  }
  const scratchWin = scratch ? (state?.windows.find((w) => w.key === scratchKey()) ?? null) : null;

  // Palette → Workspace → Open as a new pane: every session not already on screen.
  usePaletteProvider(
    'tiles',
    () =>
      sidebarOrder(state?.windows ?? [], (state?.hosts.length ?? 0) > 1, savedGroups, sessionSort, sessionOrder)
        .filter((w) => !visibleKeys.includes(w.key))
        .map((w) => ({ key: `tile:${w.key}`, label: w.title, agent: w.agent, detail: [statusWord(w), w.project].join(' · '), run: () => openTile(w.key) })),
    !!selected || !!layout,
  );

  // Palette → Run in project: each project, then what to start there.
  usePaletteProvider('projects', async () => {
    if (!state) return [];
    const host = state.hostname;
    const projects = await clientFor(host).projects().catch(() => [] as string[]);
    const presets = state.presets.filter((p) => p.available !== false && !p.hidden);
    return projects.slice(0, 30).map((path) => ({
      key: `project:${path}`,
      label: path.replace(/\/$/, '').split('/').pop() || path,
      icon: 'files' as const,
      detail: path,
      children: [
        ...presets.map((p) => ({
          key: `run:${p.id}`,
          label: `New ${p.name}`,
          agent: p.id === 'shell' ? null : p.id,
          detail: 'Starts at once with its defaults',
          run: () => {
            const still = fromHere();
            void clientFor(host)
              .create({ preset: p.id, cwd: path, session: state.defaultSession, label: '', resume: false })
              .then(async (out) => {
                await waitForWindow(() => refresh(host), { id: out.id, uid: out.uid });
                if (still()) open(keyFor(host, out.uid));
              })
              .catch((e) => showError(e, `Couldn't start ${p.name}`));
          },
        })),
        { key: 'custom', label: 'New session with options…', icon: 'plus' as const, run: () => setCreating({ cwd: path, host }) },
      ],
    }));
  });

  // Appearance → Omarchy: fetch the host's palette, again whenever it changes there.
  const { mode: themeMode } = useTheme();
  useEffect(() => {
    if (themeMode !== 'omarchy' || !state) return;
    if (!state.omarchy) return setOmarchyPalette(null);
    clientFor(state.hostname)
      .omarchyTheme()
      .then((p) => setOmarchyPalette(p))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [themeMode, state?.omarchy?.at, state?.omarchy?.name, state?.omarchy?.font]);

  // Palette → Go to: every note, the latest written first.
  usePaletteProvider(
    'notes',
    () => {
      const notes = notesHere();
      if (!notes) return [];
      return notes.notesBook().list().map((n) => ({ key: `note:${n.id}`, label: notes.noteTitle(n), icon: 'note' as const, detail: n.project ? `Note · ${n.project.path.split('/').pop()}` : 'Note', terms: ['note'] as const, run: () => openNote(n.id) }));
    },
    notesOn,
  );

  // Palette → Go to: every live session, in sidebar order.
  usePaletteProvider('sessions', () => {
    const multi = (state?.hosts.length ?? 0) > 1;
    return sidebarOrder(state?.windows ?? [], multi, savedGroups, sessionSort, sessionOrder).map((w) => ({
      key: `session:${w.key}`,
      label: w.title,
      agent: w.agent,
      detail: [statusWord(w), w.agent ? look(w.agent).name : 'Shell', machineNote(w, multi), w.project].filter(Boolean).join(' · '),
      run: () => open(w.key),
      beside: () => openTile(w.key),
    }));
  });

  // Palette → Settings: one-click settings run from there, the rest open their page.
  // Its words come with the palette's own code (CommandPalette.tsx).
  usePaletteProvider('settings', async () =>
    (await loadCommandViews()).settingsNodes((id) => {
      setLayout(null);
      setFocusPath(null);
      location.hash = sectionHash(id);
    }, state?.features),
  );

  // Keyboard into the session list: the sidebar, or the Inbox on a phone
  // (there is no sidebar there, and this command used to be absent).
  useCommand('focus-sidebar', () => {
    if (narrow) {
      showPage('inbox');
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const row = document.querySelector<HTMLElement>('.page .row');
        row?.focus();
        row?.scrollIntoView({ block: 'nearest' });
      }));
      return;
    }
    if (!sideOpen) toggleSide();
    requestAnimationFrame(() => {
      const row = ['.sidebar .side-session[aria-current]', '.sidebar .nav-item.on', '.sidebar .side-session'].map((q) => document.querySelector<HTMLElement>(q)).find(Boolean);
      row?.focus();
      row?.scrollIntoView({ block: 'nearest' });
    });
  });

  // Back to the main view from the sidebar when no session is open: the page's list, or its first control.
  useCommand(
    'focus-main',
    () => {
      if (chooserFocused) return document.querySelector<HTMLElement>('.pane.focused [data-autofocus], .pane.focused .pane-picker-filter')?.focus();
      if (focusPage()) return;
      document.querySelector<HTMLElement>('.page')?.querySelector<HTMLElement>('button, input, a[href]')?.focus();
    },
    (!selected && !layout) || chooserFocused,
  );

  /**
   * A note in a pane beside the session open last (the app's Open as new pane), or beside the
   * first one in the sidebar; with no session at all, beside a pane that asks what goes there.
   */
  function openNoteAsPane(id: string) {
    later.ask({ what: `note ${id}`, says: 'Opening the split…', ready: { says: 'The note’s split is ready', go: () => lateRef.current.openNoteAsPane(id) }, run: () => noteBeside(`note:${id}`) });
  }
  function noteBeside(note: string) {
    const live = (k: string | null) => !!k && !!state?.windows.some((w) => w.key === k);
    const base = live(lastSession.current) ? lastSession.current : (sidebarOrder(state?.windows ?? [], (state?.hosts.length ?? 0) > 1, savedGroups, sessionSort, sessionOrder)[0]?.key ?? null);
    if (!base) {
      setLayout(splitLeaf({ type: 'session', sessionKey: note }, note, 'horizontal', pickKey()));
      setFocusPath(['first']);
      return go({ page: 'inbox', selected: null });
    }
    go({ page: 'inbox', selected: base });
    splitFrom(base, 'right', note, false, true);
  }

  /**
   * Enter split view from the single session. Without a session to show, the new half asks what goes there. `before`: on
   * its left, or above. The keyboard goes to the half that asks, or to the other one with `toOther`; where you've gone on
   * writing since you asked, it stays.
   */
  function splitFrom(key: string, dir: 'right' | 'below', otherKey?: string, before = false, toOther = !otherKey) {
    const split = (writing: boolean) => {
      setLayout(splitLeaf({ type: 'session', sessionKey: key }, key, dir === 'right' ? 'horizontal' : 'vertical', otherKey ?? pickKey(), before ? 'before' : 'after'));
      splitOrigin.current = key;
      setFocusPath([before === (toOther && !writing) ? 'first' : 'second']);
    };
    later.ask({
      what: `split ${key} ${dir} ${otherKey} ${before}`,
      says: 'Opening the split…',
      run: (writing) => (writing ? keepWriting(() => flushSync(() => split(true))) : split(false)),
    });
  }

  /** The session nearest a chooser pane (its split sibling first): where a new shell or session starts. */
  function nearPane(path: Path): Win | null {
    if (!layout || !state) return current ?? null;
    for (let depth = path.length - 1; depth >= 0; depth--) {
      const n = nodeAt(layout, path.slice(0, depth));
      const key = n ? paneLeaves(n).find((p) => !isPick(p.sessionKey))?.sessionKey : undefined;
      const w = key ? state.windows.find((x) => x.key === key) : undefined;
      if (w) return w;
    }
    return current ?? null;
  }

  /**
   * For what takes a while to come into a chooser pane: asked now, it goes there later as the panes are by then.
   * The chooser closed or used for something else, or the split left: it's in the list, and nothing moves.
   */
  function fillLater(path: Path) {
    const still = fromHere(true);
    const asked = layout && nodeAt(layout, path);
    const pick = asked?.type === 'session' ? asked.sessionKey : null;
    return (key: string): boolean => {
      const now = layoutNow.current;
      if (!still() || !now || !pick) return false;
      const same = paneLeaves(now).filter((p) => p.sessionKey === pick);
      const at = same.find((p) => p.path.join('/') === path.join('/')) ?? (same.length === 1 ? same[0] : null);
      if (at) setLayout(replaceLeaf(now, at.path, key));
      return !!at;
    };
  }

  /** The session you were on had gone, and the page took you off it: where to. */
  const sentOff = useRef<{ from: string; to: typeof going.current } | null>(null);
  /**
   * What comes later in a session's place, in its own pane of a split: asked now, it opens it then, and says
   * whether it did. Gone elsewhere since, you stay there.
   */
  function insteadOf(w: Win): (key: string) => boolean {
    const pane = layout && paneLeaves(layout).find((p) => p.sessionKey === w.key);
    if (pane) return fillLater(pane.path);
    const still = fromHere();
    const over = creatingNow.current;
    return (key) => {
      // Gone from the list before the other had come, it left you on the Inbox: that wasn't you.
      const off = sentOff.current;
      const here = still() || (off?.from === w.key && off.to === going.current && creatingNow.current === over);
      if (here) open(key);
      return here;
    };
  }

  async function newShellInto(path: Path) {
    const near = nearPane(path);
    const fill = fillLater(path);
    const host = near?.host ?? state?.hostname ?? '';
    try {
      const out = await clientFor(host).create({ preset: 'shell', cwd: near?.projectPath ?? '~', session: near?.session ?? state?.defaultSession ?? '', label: '', resume: false, ...(near?.runsOn ? { placement: { hostId: near.runsOn.id } } : {}) });
      await waitForWindow(() => refresh(host), { id: out.id, uid: out.uid });
      fill(keyFor(host, out.uid));
    } catch (e) {
      showError(e, "Couldn't open a shell");
    }
  }

  /** A toast (toast.tsx): said too, and gone once it's been read. */
  const flash = (msg: string) => void toast(msg);

  useEffect(() => {
    // Back/Forward, or a hash set from outside (a push notification): the URL has moved already.
    const onHash = (e?: Event) => {
      // A step a swipe has already shown (ours, or the browser's own) lands without a second animation.
      const still = popStill.current || edgeGesture();
      popStill.current = false;
      const route = fromHash();
      if (searchLink()) setInboxSearch((s) => ({ ...s, open: true }));
      if (!route.selected) leaveSplitRef.current();
      // A link followed is told twice, and the second must not close what the first opened (#new).
      // Nor may it land what the first set out for: the browser hasn't its picture of the page you leave yet,
      // and Back slid a second Inbox away in place of the chat.
      if (e?.type !== 'hashchange' || !sameRoute(route, going.current)) goRef.current(route, { history: 'none', still, leaves: e?.type !== 'hashchange' });
      handLinkPlace();
      startFromLink();
      allFromLink();
    };
    /** An alert that leads to the Inbox shows all of it: what it's about may belong to another Space than the one chosen. The address goes back, or a second alert would change nothing. */
    const allFromLink = () => {
      if (!['all', 'interrupted'].includes(readHash(location.hash).path)) return;
      history.replaceState(history.state, '', location.pathname + location.search);
      setInboxProject('');
    };
    /** #new: New session, and the address back to the Inbox's (Back doesn't open it again). */
    const startFromLink = () => {
      if (!newLink()) return;
      history.replaceState(history.state, '', location.pathname + location.search);
      setCreating({});
    };
    handLinkPlace();
    startFromLink();
    allFromLink();
    // The installed app already open takes a launch (a shortcut, a share) in this window
    // (launch_handler focus-existing): its address, as if it had been opened.
    (window as Window & { launchQueue?: { setConsumer: (f: (p: { targetURL?: string }) => void) => void } }).launchQueue?.setConsumer(({ targetURL }) => {
      if (!targetURL) return;
      const to = new URL(targetURL);
      if (to.origin !== location.origin) return;
      if (to.pathname === '/share') return setShared(to.search);
      if (to.hash !== location.hash) location.hash = to.hash;
      else onHash();
    });
    window.addEventListener('popstate', onHash);
    window.addEventListener('hashchange', onHash);
    if (pushSupport() === 'ok') {
      registerWorker();
      // Push on here and the host no longer knows this browser (a rotated subscription): made again.
      import('./pushCare.ts')
        .then((m) => m.keepPush((on) => (pushActive.current = on)))
        .catch(() => {});
    }
    return () => {
      window.removeEventListener('popstate', onHash);
      window.removeEventListener('hashchange', onHash);
    };
  }, []);

  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    void nudges.here().then((m) => {
      m.attend({ open: (key) => openRef.current(key), inbox: () => (setInboxProject(''), goRef.current({ page: 'inbox', selected: null })), pushOn: () => pushActive.current, kit: { say, notify: m.notifyFromPage, haptic, AgentLogo, Pressable, gesture: { Drag, project, settle } } });
      attention.current = m;
      m.showing(onScreenRef.current);
      if (lastState.current) m.observe(lastState.current);
    }, () => {});
  }, []);
  // What's on screen: every pane of a split, or the route's session. By where you're going, not by what's still drawn
  // till the move begins (`go`): an alert about the session you're leaving is one you'd miss.
  const seenKeys = layout ? visibleKeys : going.current.selected ? [going.current.selected] : [];
  const shownKey = seenKeys.join(' ');
  const onScreenRef = useRef<string[]>([]);
  onScreenRef.current = seenKeys;
  useEffect(() => attention.current?.showing(shownKey ? shownKey.split(' ') : []), [shownKey]);

  // Fill the screen normally; shrink only while the software keyboard is open.
  useEffect(() => trackViewport(window, document), []);

  useEffect(() => {
    const key = resumeSolo.current;
    if (!key) return;
    resumeSolo.current = null;
    writeLayout(null);
    go({ selected: key });
  }, []);

  // Links, layouts and workspaces saved under tmux window ids: point them at the uid once. What does it is
  // loaded only for a browser that has some, and asked for again with the next state if it didn't come.
  const [oldKeys, setOldKeys] = useState<typeof import('./oldKeys.ts') | null>(null);
  useEffect(() => {
    if (!state || !hasLegacy(layout, spaces, selected, scratchKey())) return;
    if (!oldKeys) return void quietly(() => import('./oldKeys.ts')).then((m) => setOldKeys(m), () => {});
    const { upgradeKey, upgradeLayout, upgradeSpaces } = oldKeys;
    if (layout) setLayout(upgradeLayout(layout, state.windows));
    setSpaces(upgradeSpaces(spaces, state.windows));
    const scratchWas = scratchKey();
    if (scratchWas && isLegacyKey(scratchWas)) {
      try {
        const next = upgradeKey(scratchWas, state.windows);
        if (next) localStorage.setItem('ah.scratch', next);
        else localStorage.removeItem('ah.scratch');
      } catch {}
    }
    if (selected && isLegacyKey(selected)) go({ selected: upgradeKey(selected, state.windows) }, { history: 'replace' });
  }, [state, oldKeys]);

  // Handoff: tell the host which session this device is on whenever it is in use…
  const onScreen = layout ? focusKey : selected;
  const focusNow = useRef(state?.focus);
  focusNow.current = state?.focus;
  const reported = useRef<{ key: string; at: number } | null>(null);
  useEffect(() => {
    if (!state || !onScreen) return;
    const host = state.hostname;
    const report = () => {
      if (document.visibilityState !== 'visible') return;
      // Coming back fires both focus and visibilitychange, and alt-tabbing fires focus each
      // time: each report is a pass on the host and a patch to every device. Skip it while
      // no other device has taken over since this one reported this session, under 30 s ago
      // (and always within 2 s: the other's takeover may not have reached this page yet).
      const f = focusNow.current;
      const last = reported.current;
      const since = last?.key === onScreen ? Date.now() - last.at : Infinity;
      if (since < 2000 || ((!f || f.client === CLIENT_ID) && since < 30_000)) return;
      reported.current = { key: onScreen, at: Date.now() };
      void clientFor(host).focus(onScreen).catch(() => {});
    };
    const t = window.setTimeout(report, 800);
    window.addEventListener('focus', report);
    document.addEventListener('visibilitychange', report);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('focus', report);
      document.removeEventListener('visibilitychange', report);
    };
  }, [onScreen, !!state]);
  // …and mark the one another device was on last, for a quarter of an hour (Handoff.tsx).
  const [handoffSeen, setHandoffSeen] = useState(0);
  const lastFocus = state?.focus;
  const continues =
    lastFocus && lastFocus.client !== CLIENT_ID && lastFocus.at !== handoffSeen && Date.now() - lastFocus.at < 15 * 60_000 && !visibleKeys.includes(lastFocus.key)
      ? lastFocus
      : null;
  const handoff = useMemo<Handoff | null>(
    () => (continues ? { key: continues.key, device: continues.device, dismiss: () => setHandoffSeen(continues.at) } : null),
    [continues?.key, continues?.device, continues?.at],
  );

  const listed = state?.windows.find((w) => w.key === selected) ?? null;
  const ended = listed ? null : endedFor(selected);
  const relaunches = useRelaunches();
  // One on its way to another machine is on neither list for a moment: it's back as it lands.
  const onItsWay = !!moving && keyFor(moving.host, moving.ref) === selected;
  // On no list, and nothing says why.
  const lost = !!state && !!selected && !(listed || ended || layout || onItsWay || isRelaunching(selected) || isLegacyKey(selected));
  // An address may name a session this page hasn't heard of: started a moment ago, or on a list older than it.
  // Its place is kept while its host is asked. One that was here and went is gone (below), but not for the lists
  // from before it that may still come once asking has found it: it stays on the page as it was found.
  const heard = useRef(new Set<string>()).current;
  const older = useRef(0);
  const found = useRef<Win | null>(null);
  if (selected && (listed || ended) && Date.now() > older.current) heard.add(selected);
  if (listed) found.current = listed;
  // The address moves as you go, the page a moment later (motion.ts): what gives this one up must not undo that.
  const here = () => fromHash().selected === selected;
  const [unanswered, setUnanswered] = useState<string | null>(null);
  const [uid, on] = (selected ?? '').split('/').reverse();
  const opening = lost && !heard.has(selected) && unanswered !== selected && (!on || state.hosts.some((h) => h.name === on && h.online));
  const current = listed ?? (opening && found.current?.key === selected ? found.current : null);
  useEffect(() => setUnanswered(null), [selected]);
  useEffect(() => {
    if (!opening) return;
    older.current = Date.now() + UNLISTED;
    let over = false;
    let asks = 0;
    // It's most likely on the next list. The host answers with its last pass, made every second and a half: its no
    // counts from the third on. On its list and not here yet: a moment.
    const ask = async () => {
      const no = ++asks > 2;
      const s = await refresh(on);
      if (over || !here()) return;
      if (no && s && !s.windows.some((w) => w.uid === uid) && !s.history.some((h) => h.kind === 'ended' && h.ref === uid)) {
        goRef.current({ selected: null }, { still: true, history: 'replace' });
        sentOff.current = { from: selected, to: going.current };
      } else next = setTimeout(ask, 1000);
    };
    let next = setTimeout(ask, 1000);
    // No answer: the Inbox meanwhile, and the address stays, so the first list with it opens it.
    const late = setTimeout(() => setUnanswered(selected), UNLISTED);
    return () => {
      over = true;
      clearTimeout(next);
      clearTimeout(late);
    };
  }, [opening, selected]);
  // The tab's title says where you are ("Inbox · ah", a session's own title), after how many
  // things need you, the one count the sidebar, the tab bar and the Inbox show too (status.ts); a screen reader reads it as the page's name.
  const stateHere = useAnswersHere(state);
  const waitingCount = needsYou(stateHere);
  const where = current?.title ?? (opening ? 'Opening…' : inboxSearch.open ? 'Search' : PAGE_TITLE[page] ?? 'ah');
  useEffect(() => {
    document.title = `${waitingCount ? `(${waitingCount}) ` : ''}${where === 'ah' ? 'ah' : `${where} · ah`}`;
  }, [waitingCount, where]);
  // A phone leaves a session the iPhone way too: swipe in from the left edge.
  const mainRef = useRef<HTMLElement>(null);
  const underRef = useRef<HTMLDivElement>(null);
  const [peek, setPeek] = useState(false);
  // A phone's session goes back to the page it lies on, which shows under it as a finger takes it
  // away (backSwipe.ts); every other screen with a Back goes back by the same swipe.
  const sessionBack = useRef<(() => void) | null>(null);
  sessionBack.current = narrow && !!selected && !layout && !creating ? () => goBack({ selected: null }, { still: true }) : null;
  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    ownBacks.set(main, () => (sessionBack.current ? { back: sessionBack.current, under: { ref: underRef, show: setPeek } } : null));
    // Only a touch screen swipes: loaded once the page is up.
    if (matchMedia('(pointer: coarse), (any-pointer: coarse)').matches || navigator.maxTouchPoints > 0) {
      void import('./backSwipe.ts').then((m) => m.installBackSwipe({ flushSync, motion: { calm, SPRINGS }, gesture: { Drag, project, settle }, edges: { EDGE, landSwipe, ownBacks, setBackClaim }, blockingMoves, sliders: SLIDERS })).catch(() => {});
      void import('./pullGesture.ts').then((m) => m.installPullRefresh({ refreshers, haptic, leave: DUR.move })).catch(() => {});
    }
    return () => void ownBacks.delete(main);
  }, []);
  useReading(narrow && !!state && !!(creating || layout || current || ended || opening));
  // A session that is neither live nor in history (removed, or a bad link): fall back to the
  // inbox. One list of grace: a window can leave the list a tick before history has it. What the host says of
  // something else meanwhile (a focus) keeps the list as it was, and the grace with it.
  const missing = useRef<{ key: string; list: Win[] } | null>(null);
  useEffect(() => {
    // One relaunched from here goes on under its new id, in its place: alone, or in whichever pane it's in.
    if (state && layout) {
      const next = paneLeaves(layout).reduce((l, p) => {
        const to = goesOnUnder(p.sessionKey, state.windows);
        return to ? replaceLeaf(l, p.path, to) : l;
      }, layout);
      if (next !== layout) setLayout(next);
    } else if (state && selected) {
      const to = goesOnUnder(selected, state.windows);
      if (to) {
        missing.current = null;
        // Somebody already on their way elsewhere goes there.
        if (going.current.selected === selected) go({ selected: to }, { still: true, history: 'replace' });
        return;
      }
    }
    if (!lost || opening) {
      missing.current = null;
      return;
    }
    if (missing.current?.key !== selected) missing.current = { key: selected, list: state.windows };
    else if (here() && missing.current.list !== state.windows) {
      go({ selected: null }, { history: 'replace' });
      sentOff.current = { from: selected, to: going.current };
    }
  }, [state, selected, current, ended, opening, layout, relaunches]);


  async function answer(w: Win, a: 'approve' | 'deny') {
    try {
      await tellMovedOn(w, clientFor(w.host).answer(w.uid, a, w.askId));
      // On screen, the session itself shows the answer land; elsewhere (the inbox) say so.
      if (!visibleKeys.includes(w.key)) flash(a === 'approve' ? `Approved · ${w.title}` : `Denied · ${w.title}`);
    } catch (e) {
      if (!askMovedOn(e)) void showError(e, "Couldn't answer");
      return false;
    } finally {
      refresh(w.host);
    }
    return true;
  }

  /**
   * The host refused an answer because its request has gone, so what this page shows is old: it asks
   * at once, and what's there now takes the old card's place, says so in a line (the app's words) and
   * rests a moment (askGuard.ts). A card that just goes needs neither. The line as well if the old one is
   * still there a moment later (the host's list is its last look), or no answer to that either (2 s, twice).
   */
  const movedOn = async ({ w, code, answered }: MovedOn) => {
    const words = answered ? ASKS_ELSE : `${ASKS_ELSE} Your answer wasn’t sent.`;
    for (const wait of [0, 1000]) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      const s = await Promise.race([refresh(w.host), new Promise<null>((r) => setTimeout(r, 2000, null))]);
      const now = s?.windows.find((x) => x.uid === w.uid);
      if (s && now?.status !== 'waiting') return;
      if (s && nameOf(now) !== nameOf(w)) return void toast(words);
    }
    toast(code === 'not_waiting' ? 'It’s no longer waiting on that.' : words);
  };
  // Here and not in its card, which has gone when there's nothing to answer.
  const latestWindows = useRef(state?.windows ?? []);
  useLayoutEffect(() => {
    latestWindows.current = state?.windows ?? [];
    sawAll(latestWindows.current);
  }, [state?.windows]);
  const latestMovedOn = useRef(movedOn);
  latestMovedOn.current = movedOn;
  useEffect(() => {
    const heard = (e: Event) => {
      const { detail } = e as CustomEvent<MovedOn>;
      refused(detail.w);
      sawAll(latestWindows.current);
      void latestMovedOn.current(detail);
    };
    window.addEventListener('ah:moved-on', heard);
    return () => window.removeEventListener('ah:moved-on', heard);
  }, []);

  /** The key the session came back under; null when it failed (already reported). */
  async function resumeKey(host: string, ref: string) {
    try {
      // Cut off by a crash or restart (server/interruptions): restored, so one that was
      // working is told where it stopped before anything else goes in.
      const cut = state?.history.find((h) => h.host === host && h.ref === ref)?.interrupted;
      const out = cut ? await clientFor(host).restore(ref).then((x) => ({ id: x.windowId, uid: x.uid, resumed: x.resumed })) : await clientFor(host).resume(ref);
      // Listed before it's shown: a key the state doesn't have yet reads as gone.
      await waitForWindow(() => refresh(host), out);
      if (out.resumed) flash(cut ? 'Restoring…' : 'Resuming…');
      return keyFor(host, out.uid);
    } catch (e) {
      showError(e, "Couldn't resume");
      return null;
    }
  }

  async function resume(host: string, ref: string, opts: { navigate?: boolean } = {}) {
    const still = fromHere();
    // It takes a moment, and what's typed meanwhile isn't for the session you leave.
    if (opts.navigate !== false) flushSync(() => setSwitching(false));
    const on = document.activeElement;
    const was = opts.navigate !== false && on instanceof HTMLElement && on.closest('.session-body') ? on : null;
    was?.blur();
    const key = await resumeKey(host, ref);
    if (!key && document.activeElement === document.body) was?.focus({ preventScroll: true });
    // A pane resuming its own session keeps its key; it turns live where it is.
    if (key && opts.navigate !== false && still()) open(key);
  }

  /**
   * Opens a content search hit (issue #9): a transcript lands in the GUI at
   * the matching seq; a chat opens its session's past-chats at the message.
   * The jump target travels in sessionStorage because the session view (and
   * its surfaces) mount after navigation.
   */
  async function openSearchHit(asked: string, hit: SearchHit, target?: number) {
    setSwitching(false);
    const hubs = [state?.hostname ?? '', ...(state?.hosts ?? []).map((h) => h.name)];
    const host = hitHost(hit, [...new Set(hubs)].map((name) => ({ name, machines: hostState(name)?.executionHosts ?? undefined })), asked);
    const seq = hit.kind === 'transcript' ? (target ?? hit.excerpts[0]?.seq ?? undefined) : undefined;
    const msgId = hit.kind === 'chat' ? (target ?? hit.excerpts[0]?.msgId ?? undefined) : undefined;
    const w = state?.windows.find((x) => x.host === host && (hit.uid ? x.uid === hit.uid : !!hit.harnessId && x.harnessId === hit.harnessId));
    if (hit.kind === 'chat' && hit.uid && msgId != null) {
      try {
        sessionStorage.setItem('ah.chatJump', JSON.stringify({ host, uid: hit.uid, msgId }));
      } catch {}
    }
    if (w) {
      if (seq != null) {
        try {
          sessionStorage.setItem('ah.seqJump', JSON.stringify({ host, uid: w.uid, seq }));
          localStorage.setItem('ah.view', 'gui');
        } catch {}
      }
      open(w.key);
      window.dispatchEvent(new CustomEvent('ah:search-jump', { detail: { host, uid: w.uid, seq, msgId } }));
      return;
    }
    if (hit.kind === 'chat') {
      if (hit.uid && msgId != null) {
        sessionStorage.removeItem('ah.chatJump');
        setPastChatJump({ host, uid: hit.uid, msgId });
      }
      return;
    }
    // On a joined host, by its uid: its transcript's name means nothing here.
    const ref = hit.hostId ? hit.uid : hit.ref;
    if (!ref) {
      flash('Session not found.');
      return;
    }
    const still = fromHere();
    try {
      const out = await clientFor(host).resume(ref);
      await refresh(host);
      if (out.resumed) flash('Resuming…');
      if (!still()) return;
      if (seq != null) {
        try {
          sessionStorage.setItem('ah.seqJump', JSON.stringify({ host, uid: out.uid, seq }));
          localStorage.setItem('ah.view', 'gui');
        } catch {}
      }
      open(keyFor(host, out.uid));
    } catch (e) {
      showError(e, "Couldn't open that session");
    }
  }

  function sent(r: SendResult, opts: { quiet?: boolean } = {}) {
    // The GUI composer shows the message itself (in the feed, or the queue tray).
    if (r.resumed) flash('Resuming the session; your message goes in once it is ready');
    else if (r.starting) flash('Your message goes in once the agent is ready');
    // Held behind a screen in front of the prompt: say what it waits for, even where the tray shows it.
    else if (r.held) flash(HELD[r.held]);
    // Delivered shows itself where it lands; a queued message needs saying.
    else if (!opts.quiet && r.outcome !== 'delivered') flash(`Queued (${r.queued}) — sent when the agent is free`);
    refresh(current?.host);
  }

  async function shellIn(path: string, machine = '') {
    const still = fromHere();
    setDialog(null);
    const host = current?.host ?? state?.hostname ?? '';
    try {
      const out = await clientFor(host).create({ preset: 'shell', cwd: path, session: machine ? '' : (!current?.runsOn && current?.session) || (hostState(host)?.defaultSession ?? ''), label: '', resume: false, ...(machine ? { placement: { hostId: machine }, requestId: crypto.randomUUID() } : {}) });
      await refresh(host);
      if (still()) open(keyFor(host, out.uid));
    } catch (e) {
      showError(e, "Couldn't open a shell");
    }
  }

  const forget = async (h: HistoryItem) => {
    await clientFor(h.host)
      .forget(h.ref)
      .catch((e) => showError(e, "Couldn't remove it from history"));
    refresh(h.host);
  };

  const presetsFor = (host: string, on?: { id: string } | null): Preset[] => {
    const s = hostState(host);
    return s ? catalogOf(s, on && s.executionHosts?.find((m) => m.id === on.id)) : [];
  };
  const presetFor = (host: string, id: string | null, on?: { id: string } | null) => (id ? presetsFor(host, on).find((p) => p.id === id) : undefined);

  // On a phone Settings is a sheet over the page it was opened from, which stays put under it.
  const sheetBase = useRef<Page>('inbox');
  if (page !== 'settings') sheetBase.current = page;
  const shown = narrow && page === 'settings' ? sheetBase.current : page;

  // A phone's tabs, as the app's (TabBar.tsx): each keeps what was pushed on it (Review's stack
  // and layer, a session opened there) while another is in front; Search is the Inbox searching.
  const tabOf = (p: Page): Tab => (p === 'briefing' ? 'briefing' : p === 'review' ? 'review' : p === 'inbox' || p === 'settings' ? 'inbox' : 'more');
  const tab: Tab | 'search' = inboxSearch.open && shown === 'inbox' && !selected ? 'search' : tabOf(shown);
  const tabPlace = useRef<Partial<Record<Tab, { page: Page; selected: string | null; path: string }>>>({});
  /** The tab Search was tapped on: its Cancel goes back there. */
  const searchFrom = useRef<Tab>('inbox');
  /** Review's top, again: a new ReviewPage reads the address afresh. */
  const [reviewTop, setReviewTop] = useState(0);
  /** A field the Search tab's tap focuses at once, so iOS raises the keyboard inside the tap; the search field takes over. */
  const searchProxy = useRef<HTMLInputElement>(null);
  const leaveTab = () => {
    if (tab === 'search') setInboxSearch((s) => ({ ...s, open: false }));
    else tabPlace.current[tab] = { page, selected, path: readHash(location.hash).path };
  };
  const pickTab = (t: Tab) => {
    if (t === tab) {
      // The tab you're on, tapped again: what was pushed on it goes (a session, Review's layer),
      // and at its top its list scrolls up, as every iOS tab does.
      if (selected) return goBack({ selected: null });
      if (t === 'review' && readHash(location.hash).path !== 'review') {
        go({ page: 'review', selected: null }, { path: 'review' });
        setReviewTop((n) => n + 1);
        return;
      }
      mainRef.current?.querySelector<HTMLElement>(':scope > .page, :scope > * > .page')?.scrollTo({ top: 0, behavior: calm() ? 'auto' : 'smooth' });
      return;
    }
    leaveTab();
    const to = tabPlace.current[t];
    if (to) go({ page: to.page, selected: to.selected }, { path: to.path });
    else go({ page: t === 'more' ? 'jobs' : t, selected: null });
  };
  const openSearchTab = () => {
    // Inside the tap: the keyboard rises with it (the field isn't on the page yet).
    searchProxy.current?.focus({ preventScroll: true });
    if (tab === 'search') return setFocusSearch((n) => n + 1);
    searchFrom.current = tab;
    leaveTab();
    if (page !== 'inbox' || selected) {
      setInboxSearch((s) => ({ ...s, open: true }));
      setFocusSearch((n) => n + 1);
      go({ page: 'inbox', selected: null });
    } else {
      // The title's word turns from Inbox to Search, in place.
      document.documentElement.dataset.vtSearch = '';
      // The field comes with it, and the keyboard moves into it.
      transition(() => {
        setInboxSearch((s) => ({ ...s, open: true }));
        setFocusSearch((n) => n + 1);
      });
      setTimeout(() => delete document.documentElement.dataset.vtSearch, 600);
    }
  };
  /** Search's Cancel on a phone: back to the tab it was tapped on, as it was there. */
  const cancelSearchTab = () => {
    const from = searchFrom.current;
    searchFrom.current = 'inbox';
    const to = tabPlace.current[from];
    if (from !== 'inbox' && to) go({ page: to.page, selected: to.selected }, { path: to.path });
  };
  const moreItems: MenuEntry[] = [
    ...(notesOn ? [{ id: 'notes', label: 'Notes', icon: <Icon name="note" />, onAction: () => showPage('notes') }] : []),
    { id: 'jobs', label: 'Jobs', icon: <Icon name="queue" />, onAction: () => showPage('jobs') },
    { id: 'usage', label: 'Usage', icon: <Icon name="effort" />, onAction: () => showPage('usage') },
    { id: 'worktrees', label: 'Worktrees', icon: <Icon name="branch" />, onAction: () => setDialog('worktrees') },
    { separator: true },
    { id: 'commands', label: 'Commands…', icon: <Icon name="commands" />, onAction: () => setPalette(true) },
  ];

  // Each page keeps its place, as an iOS tab does: back from a session, or back on its tab,
  // the list is where you left it, and so is the copy a swipe back shows under the session.
  const pageScroll = useRef(new Map<Page, number>());
  const shownRef = useRef({ shown, selected });
  shownRef.current = { shown, selected };
  useEffect(() => {
    const save = (e: Event) => {
      const el = e.target;
      // Only the page in view: one leaving (a session opening over it) scrolls as it shrinks.
      if (shownRef.current.selected || !(el instanceof HTMLElement) || !el.classList.contains('page') || !mainRef.current?.contains(el)) return;
      pageScroll.current.set(shownRef.current.shown, el.scrollTop);
    };
    document.addEventListener('scroll', save, { capture: true, passive: true });
    return () => document.removeEventListener('scroll', save, { capture: true });
  }, []);
  useLayoutEffect(() => {
    const top = pageScroll.current.get(shown);
    if (!top) return;
    const stops: Array<() => void> = [];
    for (const root of [selected ? null : mainRef.current, peek ? underRef.current : null]) {
      const el = root?.querySelector<HTMLElement>(':scope > .page, :scope > * > .page');
      if (!el) continue;
      el.scrollTop = top;
      if (el.scrollTop >= top - 1) continue;
      // Still filling in (a card that loads after the list): follow it to the place, until a finger or wheel takes over.
      const grow = new ResizeObserver(() => {
        el.scrollTop = top;
        if (el.scrollTop >= top - 1) stop();
      });
      for (const child of Array.from(el.children)) grow.observe(child);
      const timer = window.setTimeout(() => stop(), 1500);
      const stop = () => {
        grow.disconnect();
        window.clearTimeout(timer);
        el.removeEventListener('touchstart', stop);
        el.removeEventListener('wheel', stop);
      };
      el.addEventListener('touchstart', stop, { passive: true });
      el.addEventListener('wheel', stop, { passive: true });
      stops.push(stop);
    }
    return () => stops.forEach((f) => f());
  }, [shown, !!selected, peek, !!state]);

  /** The Inbox: the page, or beside an open session what the others need (`beside`: its key). */
  const inboxPage = (beside?: string) => (
    <Inbox
      beside={beside}
      state={stateHere!}
      narrow={narrow}
      sidebar={!narrow && !tight && sideOpen}
      groupBy={inboxGroup}
      setGroupBy={setInboxGroup}
      project={inboxProject}
      setProject={setInboxProject}
      onOpen={(w, reply) => {
        open(w.key);
        if (reply) setReplyKey((n) => n + 1);
      }}
      onOpenKey={open}
      fromHere={() => fromHere()}
      onAnswer={answer}
      clientFor={clientFor}
      onNew={(where) => setCreating(where ?? {})}
      refresh={refresh}
      hostHome={(h) => hostState(h)?.home ?? state!.home}
      hostStateFor={(h) => hostState(h)}
      onSettings={() => go({ page: 'settings', selected: null })}
      onOpenNote={openNote}
      onReview={openReview}
      onResume={(h) => resume(h.host, h.ref)}
      onOpenHistory={(h) => open(keyFor(h.host, h.ref))}
      search={inboxSearch}
      setSearch={setInboxSearch}
      focusSearch={focusSearch}
      touch={touch}
      onOpenHit={openSearchHit}
      onForget={forget}
      onFork={(h) => setForking({ ref: h.ref, host: h.host, runsOn: h.runsOn, harness: h.harness, title: h.title })}
      onMove={(h) => setMoving({ ref: h.ref, host: h.host, title: h.title, live: false, on: h.runsOn?.id, copies: !h.runsOn })}
      onCancelSearch={narrow ? cancelSearchTab : undefined}
    />
  );
  // The top-level page (and, on a phone, its tab bar). On a phone it also lies under a
  // session while a swipe pulls the session away (backSwipe.ts).
  const pages = state && (
    <>
      {shown === 'briefing' ? (
        <Suspense fallback={<div className="page" />}><Briefing client={clientFor(state.hostname)} state={state} /></Suspense>
      ) : shown === 'review' ? (
        <Suspense fallback={<div className="page" />}>
          <ReviewPage key={reviewTop} client={clientFor(state.hostname)} state={state} narrow={narrow} onOpenSession={(uid) => open(uid)} />
        </Suspense>
      ) : shown === 'notes' ? (
        <Suspense fallback={<div className="page" />}>
          <NotesView state={state} narrow={narrow} client={clientFor(state.hostname)} onNewSession={(o) => setCreating(o)} onOpenSession={(key) => open(key)} onOpenAsPane={openNoteAsPane} />
        </Suspense>
      ) : shown === 'jobs' ? (
        <Suspense fallback={<div className="page" />}>
          <JobsView client={clientFor(state.hostname)} state={state} narrow={narrow} onOpenSession={(uid) => open(uid)} />
        </Suspense>
      ) : shown === 'usage' ? (
        <Suspense fallback={<div className="page" />}>
          <UsageView client={clientFor(state.hostname)} state={state} onOpenSession={(uid) => open(uid)} />
        </Suspense>
      ) : shown === 'settings' ? (
        <Suspense fallback={<div className="page" />}>
          <Settings onLocked={onLock} onNotifyChange={(on) => (pushActive.current = on)} features={state?.features} state={state} />
        </Suspense>
      ) : (
        inboxPage()
      )}
      {narrow && (
        <>
          <TabBar briefing={(state.features?.briefing ?? 0) > 0} shown={tab} badges={{ inbox: waitingCount }} onPick={pickTab} onSearch={openSearchTab} more={moreItems} />
          <input ref={searchProxy} className="search-proxy" aria-hidden tabIndex={-1} />
        </>
      )}
    </>
  );

  const openSpace = (name: string, host: string) => {
    setInboxProject(storedProject({ name, host }));
    showPage('inbox');
  };
  useEffect(() => {
    const onOpenSpace = (e: Event) => {
      const detail = (e as CustomEvent<{ name?: string; host?: string }>).detail;
      if (detail?.name && detail?.host) openSpace(detail.name, detail.host);
    };
    // A conversation's usage (its session's menu, Usage's Busiest conversations): one sheet for both.
    const onUsage = (e: Event) => setUsageOf((e as CustomEvent<{ uid: string; host?: string; title: string }>).detail);
    const onNewSpace = (e: Event) => setMaking((e as CustomEvent<{ host?: string; project?: string }>).detail ?? {});
    window.addEventListener('ah:new-space', onNewSpace);
    window.addEventListener('ah:open-space', onOpenSpace);
    window.addEventListener('ah:session-usage', onUsage);
    return () => {
      window.removeEventListener('ah:new-space', onNewSpace);
      window.removeEventListener('ah:open-space', onOpenSpace);
      window.removeEventListener('ah:session-usage', onUsage);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sliding over the page, picking anything puts it away (as iPadOS apps' sidebars do).
  const over = <A extends unknown[]>(f: (...a: A) => void) => (...a: A) => {
    if (tight) setSideOver(false);
    f(...a);
  };
  const sidebar = (
        <Sidebar
          workspaces={{
            current: spaces.current,
            used: [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((n) => (n === spaces.current ? occupied(nowSlot()) : occupied(spaces.slots[n]))),
          }}
          onWorkspace={switchWorkspace}
          state={stateHere!}
          error={error}
          page={creating ? null : page}
          selected={creating ? null : (focusKey ?? selected)}
          starting={!!creating}
          visibleKeys={visibleKeys}
          device={deviceName()}
          onCollapse={tight ? () => setSideOver(false) : toggleSide}
          onPage={over(showPage)}
          onSelect={over(open)}
          onSearch={over(() => setSwitching(true))}
          onNew={over((where?: Parameters<typeof setCreating>[0]) => setCreating(where ?? {}))}
          onOpenSpace={over(openSpace)}
          onNewSpace={over((from?: { project: string; host: string }) => setMaking(from ?? {}))}
          space={sideSpace}
          spaces={sideProjects}
          spaced={spaced}
          lists={madeSpaces.lists}
          onSpace={(p) => setInboxProject(storedProject(p))}
          made={madeHere}
          madeRead={madeSpaces.read}
          onWorktrees={over(() => setDialog('worktrees'))}
          onReorder={(uid, host, order) => {
            // One move can save several rows: refresh once they are all saved,
            // so the list never shows a half-applied order (and rows don't bounce).
            const batch = (reorders.current[host] ??= []);
            batch.push(clientFor(host).order(uid, order).catch((e) => void showError(e, "Couldn't move it")));
            if (batch.length > 1) return;
            queueMicrotask(() => {
              delete reorders.current[host];
              void Promise.all(batch).then(() => refresh(host));
            });
          }}
          onKill={terminate}
          onFork={(w) => setForking({ ref: w.uid, host: w.host, runsOn: w.runsOn, harness: w.agent, title: w.title })}
        />
  );
  // What a list row's held-finger menu does in place (PressMenu.tsx).
  // The same value until the host or its review state changes: a new one on every render redrew
  // everything that reads it (the composer, the review dialog) with each state patch.
  const openReviewRef = useRef(openReview);
  openReviewRef.current = openReview;
  const reviewHost = state?.hostname ?? '';
  const reviewState = state?.review ?? null;
  const fromHereRef = useRef(fromHere);
  fromHereRef.current = fromHere;
  const reviewContext = useMemo(() => ({ host: reviewHost, state: reviewState, open: (stack: string, pr?: number | null) => openReviewRef.current(stack, pr), fromHere: () => fromHereRef.current() }), [reviewHost, reviewState]);
  const sessionActions: SessionActions = {
    open: (w) => open(w.key),
    pin: (w) => void clientFor(w.host).pin(w.uid, !w.pinned).then(() => refresh(w.host), (e) => showError(e, "Couldn't pin")),
    fork: (w) => setForking({ ref: w.uid, host: w.host, runsOn: w.runsOn, harness: w.agent, title: w.title }),
    kill: terminate,
    works: (x, version) => worksFor(x, hostState(x.host)?.features, version),
    agentsOn: (x) => (x.runsOn ? (hostState(x.host)?.executionHosts?.find((h) => h.id === x.runsOn!.id)?.agents ?? []) : null),
    machines: (host) => machinesOf(hostState(host), HOST_FILES).flatMap((m) => (m.kind === 'local' ? [''] : m.online ? [m.id] : [])),
    find: (host, uid) => hostState(host)?.windows.find((x) => x.uid === uid) ?? hostState(host)?.history.find((x) => x.ref === uid) ?? null,
    movable: (host, agent) => movesMachine(hostState(host), agent),
    move: moveSession,
    client: clientFor,
  };
  const rawSettingsPart = useSectionPart();
  const settingsPart = rawSettingsPart === 'storage' && (state?.features?.storage ?? 0) < 1 ? null : rawSettingsPart;
  const sideOverRef = useRef<HTMLDivElement>(null);
  const sideScrimRef = useRef<HTMLDivElement>(null);
  // A drag in from the edge shows the sidebar before it is open: it follows the finger.
  const sidePeek = useSideSwipe(tight, sideOver, setSideOver, sideOverRef, sideScrimRef);
  // Slid over the page, the sidebar has the keyboard, as a dialog does: focus on the row you're
  // on, the page underneath out of reach (inert, so typing can't land in its composer), and
  // focus back where it was when it goes.
  useEffect(() => {
    if (!sideOver) return;
    const before = document.activeElement as HTMLElement | null;
    const main = mainRef.current;
    if (main) main.inert = true;
    const raf = requestAnimationFrame(() => {
      const panel = sideOverRef.current;
      const row = panel?.querySelector<HTMLElement>('.side-session.on, .nav-item.on') ?? panel?.querySelector<HTMLElement>('button, [href], input');
      row?.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(raf);
      if (main) main.inert = false;
      const now = document.activeElement;
      if ((!now || now === document.body || !now.isConnected) && before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [sideOver]);

  return (
    <PresetsContext.Provider value={presetFor}>
    <HostPresetsContext.Provider value={presetsFor}>
    <HostFeaturesContext.Provider value={(host) => hostState(host)?.features}>
    <JobsContext.Provider value={jobsHere}>
    <ResumeContext.Provider value={state ? { history: state.history, resume: (h) => resumeKey(h.host, h.ref), insteadOf, discard: terminate } : null}>
    <ReviewContext.Provider value={reviewContext}>
    <SessionInboxContext.Provider value={narrow || !stateHere ? null : { draw: (w) => inboxPage(w.key), count: (w) => needsBeside(stateHere, w, sideSpace, spaced) }}>
    <HandoffContext.Provider value={handoff}>
    <SessionActionsContext.Provider value={sessionActions}>
    <div
      className={`app ${narrow ? 'narrow' : ''} ${book && sideOpen ? 'book' : ''}`}
      style={book && sideOpen ? ({ '--fold-x': `${fold!.at}px`, '--fold-gap': `${fold!.gap}px` } as React.CSSProperties) : undefined}
    >
      <Shortcuts />
      <WhichKey submap={submap} />
      {!tight && sideOpen ? (
        sidebar
      ) : (
        !narrow && (
          <div className="rail">
            <button className="icon-btn" onClick={toggleSide} title={shortcutTitle('Show sidebar', 'toggle-sidebar')} aria-label="Show sidebar" aria-expanded={tight ? sideOver : false}>
              <Icon name="panel" />
            </button>
          </div>
        )
      )}
      {tight && (sideOver || sidePeek) && (
        <>
          <div className="side-scrim" ref={sideScrimRef} onClick={() => setSideOver(false)} aria-hidden />
          <div className="side-over" role="dialog" aria-label="Sidebar" ref={sideOverRef}>
            {sidebar}
          </div>
        </>
      )}

      {peek && pages && (
        <div className="under" ref={underRef} aria-hidden inert>
          {pages}
        </div>
      )}
      <main className="main" ref={mainRef} data-screen>
        {state && ((state.api ?? 0) < API_VERSION || hostBehind(state.features)) && (
          <div className="stale-banner">
            <span className="grow">This page is newer than the running ah server. Restart the server to finish updating; sessions keep running.</span>
            <button className="btn small" onClick={() => void import('./restartServer.ts').then((m) => m.restartServer())}>
              Restart
            </button>
          </div>
        )}
        {layout && state && !Workspace.here() ? (
          <PaneFrames layout={layout} fold={fold} narrow={narrow} onExit={exitSplit} />
        ) : layout && state ? (
          <Workspace
            layout={layout}
            fold={fold}
            state={state}
            onNoteSession={(o) => setCreating(o)}
            windows={state.windows}
            narrow={narrow}
            touch={touch}
            multiHost={state.hosts.length > 1}
            home={state.home}
            replyKey={replyKey}
            focusPath={focusPath}
            clientFor={clientFor}
            hostHome={(host) => hostState(host)?.home ?? state.home}
            onFocus={setFocusPath}
            onLayout={setLayout}
            onAnswer={answer}
            onSent={sent}
            onTerminate={terminate}
            endedFor={endedFor}
            feedFor={(host, harness) => presetFor(host, harness)?.feed ?? null}
            onResume={(h) => resume(h.host, h.ref, { navigate: false })}
            onStartSession={startWith}
            refresh={refresh}
            onExit={exitSplit}
            zoom={zoom}
            origin={splitOrigin.current}
            onUnzoom={() => setZoom(false)}
            onNewShell={(path) => void newShellInto(path)}
            renderNew={(path, onCancel) => (
              <Suspense fallback={null}>
              <NewDialog
                hosts={state.hosts.filter((h) => h.online).map((h) => h.name)}
                initialHost={nearPane(path)?.host ?? state.hostname}
                hostState={hostState}
                clientFor={clientFor}
                initialCwd={nearPane(path)?.projectPath ?? lastCwd(nearPane(path)?.host ?? state.hostname)}
                spaces={madeSpaces.lists}
                onClose={onCancel}
                onSent={sent}
                onCreated={async (host, id, uid, here) => {
                  if (!here) return;
                  const fill = fillLater(path);
                  await waitForWindow(() => refresh(host), { id, uid });
                  fill(keyFor(host, uid));
                }}
              />
              </Suspense>
            )}
          />
        ) : current && state ? (
          <Session
            key={current.key}
            w={current}
            client={clientFor(current.host)}
            windows={sidebarOrder(state.windows, state.hosts.length > 1, savedGroups, sessionSort, sessionOrder)}
            clientFor={clientFor}
            narrow={narrow}
            touch={touch}
            multiHost={state.hosts.length > 1}
            home={hostState(current.host)?.home ?? state.home}
            replyKey={replyKey}
            onBack={() => goBack({ selected: null })}
            onAnswer={answer}
            onSent={sent}
            onTerminate={() => {
              open(null);
              terminate(current);
            }}
            refresh={() => refresh(current.host)}
            onStartSession={(prompt, preset) => startWith(current, prompt, preset)}
            // A phone has no room for panes beside each other: no split actions on its menu.
            onSplit={narrow ? undefined : (dir) => splitFrom(current.key, dir)}
            onOpenKey={open}
            onSplitWith={narrow ? undefined : (key) => splitFrom(current.key, 'right', key)}
          />
        ) : ended && state ? (
          <Suspense fallback={null}>
            <EndedSession
              key={selected}
              item={ended}
              client={clientFor(ended.host)}
              feed={presetFor(ended.host, ended.harness)?.feed ?? null}
              narrow={narrow}
              onResume={() => resume(ended.host, ended.ref)}
              onClose={() => open(null)}
            />
          </Suspense>
        ) : opening ? (
          <>
            {narrow && (
              <header className="session-head">
                <button className="icon-btn" onClick={() => goBack({ selected: null })} aria-label="Back" data-back>
                  <Icon name="back" size={24} />
                </button>
              </header>
            )}
            <div className="page">
              <p className="hint opening">Opening…</p>
            </div>
          </>
        ) : state ? (
          pages
        ) : (
          <div className="page">
            <p className="hint">{error ? cutOff(error, 'the server') : 'Connecting…'}</p>
          </div>
        )}
      {/* Never a modal: the form takes the space a session would (phone and desktop alike). */}
      {shared !== null && (
        <Suspense fallback={null}>
          <ShareDialog
            query={shared}
            notes={notesOn}
            onClose={() => setShared(null)}
            onSession={(text) => {
              setShared(null);
              setCreating({ prompt: text });
            }}
            onNote={(id) => {
              setShared(null);
              openNote(id, { focus: true });
            }}
          />
        </Suspense>
      )}
      {making && state && (
        <Suspense fallback={<Coming onClose={() => setMaking(null)} />}>
          <NewSpaceDialog
            client={clientFor(making.host ?? state.hostname)}
            project={making.project}
            windows={state.windows.filter((w) => w.host === (making.host ?? state.hostname))}
            onClose={() => setMaking(null)}
            onOpen={(name) => {
              setMaking(null);
              openSpace(name, making.host ?? state.hostname);
            }}
          />
        </Suspense>
      )}
      {creating && state && (
        <Suspense fallback={<><div className="page" /><Coming onClose={() => setCreating(null)} /></>}>
        <NewDialog
          // Asked for a project (its own +) while it's open: that project's.
          key={`${creating.host ?? ''}/${creating.machine ?? ''}/${creating.cwd ?? ''}`}
          hosts={state.hosts.filter((h) => h.online).map((h) => h.name)}
          initialHost={creating.host ?? current?.host ?? state.hostname}
          hostState={hostState}
          clientFor={clientFor}
          initialCwd={creating.cwd ?? current?.projectPath ?? lastCwd(creating.host ?? current?.host ?? state.hostname)}
          initialPrompt={creating.prompt}
          initialPreset={creating.preset}
          initialMachine={creating.machine}
          placed={!!(creating.cwd || creating.machine)}
          spaceContext={creating.spaceContext}
          spaces={madeSpaces.lists}
          onClose={() => setCreating(null)}
          onAgain={() => openAnew(creating)}
          onSent={sent}
          onCreated={async (host, id, uid, here) => {
            const noteId = creating.noteId;
            // Gone elsewhere since Start, you stay there, and a New session opened since stays open.
            const stayed = here && sameRoute(going.current, { page, selected });
            if (stayed) setCreating(null);
            const at = going.current;
            // The new window can miss the next tick; opening immediately
            // selects a key nothing matches and the missing-selection
            // fallback bounces to the inbox. Wait until state lists it.
            await waitForWindow(() => refresh(host), { id, uid });
            if (stayed && going.current === at && (!creatingNow.current || creatingNow.current === creating)) open(keyFor(host, uid));
            if (noteId) noteStarted(noteId, host, uid);
          }}
        />
        </Suspense>
      )}
      </main>


      {narrow && page === 'settings' && state && (
        <Sheet
          label="Settings"
          className="settings-sheet"
          onClose={() => goBack({ page: sheetBase.current }, { still: true })}
          // A section is a page you went into, as in iOS Settings: its name, and Back to the list.
          title={settingsPart ? SECTION_NAMES[settingsPart] : undefined}
          onBack={settingsPart ? backToList : undefined}
          backLabel="Settings"
        >
          <Suspense fallback={<div className="page" />}>
            <Settings phone onLocked={onLock} onNotifyChange={(on) => (pushActive.current = on)} features={state?.features} state={state} />
          </Suspense>
        </Sheet>
      )}

      <Suspense fallback={<Coming onClose={() => (setForking(null), setUsageOf(null), setMoving(null))} />}>
      {forking && state && (
        <ForkDialog
          client={clientFor(forking.host)}
          target={forking}
          onClose={() => setForking(null)}
          onForked={async (uid) => {
            const host = forking.host;
            const still = fromHere();
            setForking(null);
            await refresh(host);
            if (still()) open(keyFor(host, uid));
          }}
        />
      )}
      {usageOf && state && (
        <SessionUsage
          client={clientFor(usageOf.host)}
          uid={usageOf.uid}
          title={usageOf.title}
          onClose={() => setUsageOf(null)}
          onOpen={state.windows.some((w) => w.uid === usageOf.uid) && keyFor(usageOf.host ?? state.hostname, usageOf.uid) !== selected ? () => (setUsageOf(null), open(keyFor(usageOf.host ?? state.hostname, usageOf.uid))) : undefined}
        />
      )}
      {moving && state && (
        <MoveDialog
          client={clientFor(moving.host)}
          target={moving}
          hosts={moving.copies ? state.hosts.filter((x) => x.online && x.name !== moving.host).map((x) => x.name) : []}
          machines={machinesOf(hostState(moving.host), MOVE_MACHINE)}
          brings={(hostState(moving.host)?.features?.moveWork ?? 0) >= 1}
          onClose={() => setMoving(null)}
          onArrived={(name, problem) => {
            setMoving(null);
            if (problem) void showError(new Error(problem), `Moved to ${name}`);
            else flash(`Moved to ${name}`);
            void refresh(moving.host);
          }}
          onMoved={(host, uid) => {
            setMoving(null);
            void resume(host, uid);
          }}
        />
      )}
      </Suspense>

      {keymap && commandViews && <commandViews.ShortcutsDialog onClose={() => setKeymap(false)} />}


      {scratchWin && state && (
        <div className="scratchpad" role="dialog" aria-label="Scratchpad shell">
          <Session
            key={`scratch:${scratchWin.key}`}
            w={scratchWin}
            client={clientFor(scratchWin.host)}
            windows={state.windows}
            clientFor={clientFor}
            narrow={narrow}
            touch={touch}
            multiHost={state.hosts.length > 1}
            home={hostState(scratchWin.host)?.home ?? state.home}
            replyKey={0}
            onBack={() => setScratch(false)}
            onAnswer={answer}
            onSent={sent}
            onTerminate={() => {
              setScratch(false);
              terminate(scratchWin);
            }}
            refresh={() => refresh(scratchWin.host)}
          />
        </div>
      )}

      {(palette || keymap) && !commandViews && <Coming onClose={noCommands} />}
      {palette && commandViews && (
        <commandViews.CommandPalette
          key={again}
          onClose={() => setPalette(false)}
          onRun={(node) => {
            // Drawn at once, then done: the dialog has let go of focus, so Reply and the other focus actions land, and the
            // keyboard is never back where you were first. What it opens has the letter that hurried it (sheet.tsx).
            flushSync(() => setPalette(false));
            flushSync(() => void (node.command ? runCommand(node.command) : node.run?.()));
          }}
        />
      )}

      {switching && state && (
        <Suspense fallback={<Coming onClose={notSwitching} />}>
        <Switcher
          key={again}
          windows={state.windows}
          history={state.history}
          hosts={state.hosts.filter((h) => h.online).map((h) => h.name)}
          onSearchContent={(host, q, signal) => clientFor(host).search(q, false, signal)}
          onPick={(key) => {
            setSwitching(false);
            setSwitchTile(false);
            open(key);
          }}
          onResume={(host, ref) => {
            setSwitching(false);
            resume(host, ref);
          }}
          onContent={(host, hit) => void openSearchHit(host, hit)}
          onNote={
            notesOn
              ? (id) => {
                  setSwitching(false);
                  openNote(id);
                }
              : undefined
          }
          tile={switchTile}
          onSplit={(key) => {
            setSwitching(false);
            setSwitchTile(false);
            openTile(key);
          }}
          onShowAll={(text) => {
            setSwitching(false);
            setInboxSearch({ open: true, query: text });
            if (!touch) setFocusSearch((n) => n + 1);
            setLayout(null);
            setFocusPath(null);
            go({ page: 'inbox', selected: null });
          }}
          onClose={notSwitching}
        />
        </Suspense>
      )}

      {pastChatJump && (
        <Suspense fallback={null}>
          <ChatSearchDialog key={`${pastChatJump.host}:${pastChatJump.uid}:${pastChatJump.msgId}`} client={clientFor(pastChatJump.host)} jump={pastChatJump} onClose={() => setPastChatJump(null)} />
        </Suspense>
      )}

      {dialog === 'worktrees' && (
        <Suspense fallback={<Coming onClose={() => setDialog(null)} />}>
        <WorktreesDialog
          client={clientFor(current?.host)}
          machines={machinesOf(hostState(current?.host ?? state?.hostname ?? ''), HOST_PAGES)}
          supportsCheckouts={(hostState(current?.host ?? state?.hostname ?? '')?.features?.checkouts ?? 0) >= 1}
          onClose={() => setDialog(null)}
          onShell={shellIn}
          onOpenSession={(uid) => {
            if (!state) return;
            const h = current?.host ?? state.hostname;
            const target = state.windows.find((w) => w.uid === uid && w.host === h) ?? state.windows.find((w) => w.uid === uid);
            if (target) open(target.key);
          }}
          onNewSession={(cwd, machine) => setCreating({ cwd, host: current?.host, machine })}
        />
        </Suspense>
      )}

      {creatingReview.at}
      {updateOffer.at}
      {nudges.at}
      <Reach error={error} host={state?.hostname ?? null} />
    </div>
    </SessionActionsContext.Provider>
    </HandoffContext.Provider>
    </SessionInboxContext.Provider>
    </ReviewContext.Provider>
    </ResumeContext.Provider>
    </JobsContext.Provider>
    </HostFeaturesContext.Provider>
    </HostPresetsContext.Provider>
    </PresetsContext.Provider>
  );
}
