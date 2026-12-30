import { workingSince } from './activity.ts';
import { copies, onlyHeld, pastes, steered, typedGoesTo, writes } from './pageChange.ts';
import { mayAnswerFromAfar, useAskCame, useAskShown } from './askGuard.ts';
import { Coming } from './Coming.tsx';
import { partOf } from './part.tsx';
import { broughtByKey } from './pointer.ts';
import { pressingWords, quiet, wakes } from './pressAnswers.ts';
import { WorkingTime } from './WorkingTime.tsx';
import { Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { lazyPage, lazyRetry, loadRetry, quietly } from './hostReach.ts';
import { useHardwareKeyboard } from './hardwareKeyboard.ts';
import { askConfirm, canUndoDelete, offerResume, offerTerminal, removeQueued, showError, showMissing, takeQueued } from './ask.tsx';
import { copyText } from './selection.ts';
import { confirmTerminate } from './Sidebar.tsx';
import { Icon } from './icons.tsx';
import { deviceName, type HistoryItem, type HostApi, type SendResult, type Win } from './api.ts';
import { age, look } from './agents.ts';
import { statusWord } from './status.ts';
import { workersOf } from './spaceWins.ts';
import { HOST_FILES, REVIEW_THERE, SESSION_THERE, machineName } from './machines.ts';
import { useClientOf, useWorks } from './useMachine.ts';
import { SessionActionsContext } from './PressMenu.tsx';
import { AgentLogo } from './logos.tsx';
import type { Recovery } from './api.ts';
import { HostFeaturesContext, HostPresetsContext } from './ModelPicker.tsx';
import { recentFor, ResumeContext } from './recent.ts';
import { defaultView, surfaceFor, VIEW_LABEL, viewsFor, type SurfaceHandle, type View } from './surface.ts';
import { ComposerBar, type ComposerHandle } from './Composer.tsx';
import { MobileOverlay } from './MobileOverlay.tsx';
import { useFileDrop } from './useFileDrop.ts';
import { BranchPicker, BranchSheet, ChangesPanel, usePull } from './Branch.tsx';
import { PullAnchor } from './PullAnchor.tsx';
import { ReviewContext, useReviewFor } from './reviewContext.ts';
import { reviewCalls } from './reviewCalls.ts';
/** How its checkout was set up: few sessions have any to tell of. Until it's here the header is as without one. */
const Setup = partOf(() => import('./NewDialog.tsx').then((m) => m.Setup), false);
// Side chat and past chats (with the markdown renderer) load when the Chat panel first opens.
const SideChat = lazyRetry(() => import('./SideChat.tsx').then((m) => ({ default: m.SideChat })));
const ChatHistory = lazyRetry(() => import('./ChatHistory.tsx').then((m) => ({ default: m.ChatHistory })));
const StackPanel = lazyRetry(() => import('./review/SessionStack.tsx'));
// A session's panels and dialogs load when first opened, not with the first screen: they were
// ~15% of the main chunk. They're fetched in the background a few seconds after start.
const load = {
  files: () => import('./Files.tsx'),
  queue: () => import('./Queue.tsx'),
  preview: () => import('./Preview.tsx'),
  fork: () => import('./ForkDialog.tsx'),
  continueIn: () => import('./ContinueDialog.tsx'),
  sendTo: () => import('./SendToDialog.tsx'),
  sendLater: () => import('./SendLater.tsx'),
  snapshots: () => import('./Snapshots.tsx'),
};
const FilesPanel = lazyRetry(() => load.files().then((m) => ({ default: m.FilesPanel })));
const QueuePanel = lazyRetry(() => load.queue().then((m) => ({ default: m.QueuePanel })));
const PreviewPanel = lazyRetry(() => load.preview().then((m) => ({ default: m.PreviewPanel })));
const ForkDialog = lazyRetry(() => load.fork().then((m) => ({ default: m.ForkDialog })));
const ForksDialog = lazyRetry(() => load.fork().then((m) => ({ default: m.ForksDialog })));
const ContinueDialog = lazyRetry(() => load.continueIn().then((m) => ({ default: m.ContinueDialog })));
const SendLater = lazyRetry(() => load.sendLater().then((m) => ({ default: m.SendLater })));
const SendToDialog = lazyRetry(() => load.sendTo().then((m) => ({ default: m.SendToDialog })));
const SnapshotsPanel = lazyRetry(() => load.snapshots().then((m) => ({ default: m.SnapshotsPanel })));
const CaptureDialog = lazyPage(() => import('./CaptureDialog.tsx').then((m) => ({ default: m.CaptureDialog })));
const MoveToSpaceDialog = lazyRetry(() => import('./SpaceDialogs.tsx').then((m) => ({ default: m.MoveToSpaceDialog })));
const AttachedTerminalPanel = lazyRetry(() => import('./AttachedTerminal.tsx').then((m) => ({ default: m.AttachedTerminalPanel })));
if (typeof window !== 'undefined') window.setTimeout(() => Object.values(load).forEach((f) => void quietly(f as () => Promise<unknown>).catch(() => {})), 5000);
import { ShortcutHint, shortcutTitle, useCommand, usePaletteProvider, useShortcutRevision } from './shortcuts.tsx';
import { Popover } from './ModelPicker.tsx';
import { commandLabel as L } from './shortcuts.ts';
import { runCommand } from './shortcuts.ts';
import { leadTo } from './asks.ts';
import { useLaunch, useLaunchPalette } from './useLaunch.ts';
import { Glide } from './Glide.tsx';
import { leaving } from './motion.ts';
import { toggleSteps, useStepsHidden } from './gui/steps.ts';
import { Sheet } from './sheet.tsx';
import { AhMenu, under, type MenuEntry } from './AhMenu.tsx';
import { SubagentsDialog, SubagentsPill } from './Subagents.tsx';
import { placeOf } from './requeue.ts';
import { runInShell, runPlace } from './runInShell.ts';
import { LINK_PLACE_TTL, type LinkPlace } from './place.ts';
import { QueueCount, StatusDot, StatusPill } from './states.tsx';
import { clock } from './dates.ts';
import { SessionMark } from './SessionMark.tsx';

type Panel = 'diff' | 'files' | 'chat' | 'queue' | 'snapshots' | 'preview' | 'stack' | 'terminal';

type Props = {
  w: Win;
  client: HostApi;
  /** Live sessions in sidebar order. Send to… picks one of the others. */
  windows: Win[];
  clientFor: (host: string | undefined) => HostApi;
  narrow: boolean;
  touch: boolean;
  multiHost: boolean;
  /** Host home dir, to turn "~/x" into an absolute path. */
  home: string;
  /** Bumped when the user chose "Reply" somewhere, to focus input. */
  replyKey: number;
  onBack: () => void;
  onAnswer: (w: Win, answer: 'approve' | 'deny') => void;
  onSent: (r: SendResult, opts?: { quiet?: boolean }) => void;
  /** Confirmed: the parent closes this view and kills the window (optimistically). */
  onTerminate: () => void;
  refresh: () => void;
  /** Navigate to another session by key (fork focus, fork family). */
  onOpenKey?: (key: string) => void;
  /** This session receives UI shortcuts. Split view sets it on the focused pane. */
  active?: boolean;
  /** Open another session beside this one in split view (fork comparison). */
  onSplitWith?: (key: string) => void;
  /** Split this pane (F45). Provided by the workspace; hidden in single view. */
  onSplit?: (direction: 'right' | 'below') => void;
  /** Replace this pane's session (F45). */
  onReplace?: () => void;
  /** Close this pane without killing the session (F45). */
  onClosePane?: () => void;
  /** Flip the split that holds this pane, side by side or stacked. */
  onFlipSplit?: () => void;
  /** This pane's path in the split tree (`first/second`). Set while it can be dragged. */
  panePath?: string;
  /** Fires when a pane drag starts or ends, so the workspace can show edge docks. */
  onPaneDrag?: (active: boolean) => void;
  /**
   * Send to… → New session, and Continue in… on an older host: New session with this first message (and agent). One
   * still to be put together opens it only for who is still here by then.
   */
  onStartSession?: (prompt: string | Promise<string>, preset?: string) => Promise<void>;
};

const onToast = (msg: string) => window.dispatchEvent(new CustomEvent('ah:toast', { detail: msg }));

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
    (next) => {
      setV(next);
      try {
        localStorage.setItem(key, next);
      } catch {}
    },
  ];
}

/** "iPad and Mac" — other devices looking at this session right now. */
function others(devices: string[]): string | null {
  const rest = [...devices];
  const mine = rest.indexOf(deviceName());
  if (mine >= 0) rest.splice(mine, 1);
  const uniq = [...new Set(rest)];
  if (!uniq.length) return null;
  return uniq.length === 1 ? uniq[0] : `${uniq.slice(0, -1).join(', ')} and ${uniq.at(-1)}`;
}

/** Drag handle on the side panel's edge. Double-click resets the width. */
function PanelDivider({ onResize, onReset }: { onResize: (dx: number) => void; onReset: () => void }) {
  const dragging = useRef<number | null>(null);
  const lastX = useRef(0);
  return (
    <div
      className="divider v panel-divider"
      title="Drag to resize (double-click to reset). Focused: arrows resize, Home resets."
      tabIndex={0}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize side panel"
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          onResize((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 120 : 40));
        } else if (e.key === 'Home') {
          e.preventDefault();
          onReset();
        }
      }}
      onPointerDown={(e) => {
        dragging.current = e.pointerId;
        lastX.current = e.clientX;
        e.currentTarget.setPointerCapture(e.pointerId);
        e.preventDefault();
      }}
      onPointerMove={(e) => {
        if (dragging.current !== e.pointerId) return;
        onResize(e.clientX - lastX.current);
        lastX.current = e.clientX;
      }}
      onPointerUp={() => {
        dragging.current = null;
      }}
      onPointerCancel={() => {
        dragging.current = null;
      }}
      onLostPointerCapture={() => {
        dragging.current = null;
      }}
      onDoubleClick={onReset}
    />
  );
}

const DEFAULT_PANEL_WIDTH = 420;

export function Session({ w, client: hub, windows, clientFor, narrow, touch: touchScreen, multiHost, home, replyKey, onBack, onAnswer, onSent, onTerminate, refresh, onSplit, onReplace, onClosePane, onFlipSplit, panePath, onPaneDrag, onOpenKey, onSplitWith, onStartSession, active = true }: Props) {
  // A touch screen with a hardware keyboard (an iPad on a Magic Keyboard) is a keyboard device:
  // the session takes the keyboard as it opens, and the terminal needs no on-screen keys.
  const client = useClientOf(hub, w);
  const hw = useHardwareKeyboard();
  const touch = touchScreen && !hw;
  const surface = useRef<SurfaceHandle>(null);
  const body = useRef<HTMLDivElement>(null);
  // On a joined host, what its ah is new enough to do there.
  const works = useWorks(w);
  const reviewable = works(REVIEW_THERE);
  const review = useReviewFor(w.host, w.uid, reviewable ? w.branch : null, w.project);
  const [openingReview, setOpeningReview] = useState(false);
  const features = useContext(HostFeaturesContext)(w.host);
  const actions = useContext(SessionActionsContext);
  const there = works(SESSION_THERE);
  const filesThere = works(HOST_FILES);
  const terminalSupported = there && (features?.attachedTerminal ?? 0) > 0;
  // Snippets always target this session's companion shell. Keep the transcript callback
  // stable as polling changes the session's status and the attachment's activity.
  const latest = useRef({ w, client, narrow, refresh });
  latest.current = { w, client, narrow, refresh };
  const runsIn = runPlace(w);
  const snippetRun = useMemo(
    () =>
      w.agent && terminalSupported
        ? {
            place: runsIn,
            run: (snippet: string, run = true) => {
              const { w, client, narrow, refresh } = latest.current;
              if (narrow) setTab('terminal');
              else { setPanel('terminal'); setPanelCollapsed(false); }
              void runInShell(client, w, snippet, run)
                .then(() => {
                  refresh();
                  if (!run) onToast('Typed in the terminal. Press Return to run it.');
                })
                .catch((e) => showError(e, run ? "Couldn't run it" : "Couldn't type it"));
            },
            canType: (features?.attachedTerminal ?? 0) > 1,
          }
        : undefined,
    [!!w.agent, runsIn, terminalSupported, features?.attachedTerminal],
  );
  // 'main' is the session itself, drawn by whichever surface is chosen.
  const [tabPicked, setTab] = useState<'main' | Panel>('main');
  const [queueSlot, setQueueSlot] = useState<HTMLDivElement | null>(null);
  const [storedPanel, setPanel] = stored<Panel | ''>('ah.panel', '');
  // Turns, a queue and forks belong to agents: a plain shell has none. The open
  // panel is remembered per device, so on a shell an agent-only one shows Files.
  const turns = !!w.agent;
  // The queue stays reachable while something waits in it, its agent gone or not (an exited
  // agent's queue is where Resume is offered).
  const queueShown = turns || w.queued > 0;
  // The stack a session builds is read on the host Review lives on, in a git checkout.
  const reviewHost = useContext(ReviewContext)?.host;
  const stackTab = reviewHost === w.host && !!w.branch && reviewable;
  const has: Record<Panel, boolean> = { terminal: terminalSupported, diff: true, stack: stackTab, files: filesThere, chat: there, queue: queueShown, snapshots: turns && there, preview: there };
  const panel: Panel | '' = !storedPanel || has[storedPanel] ? storedPanel : has.files ? 'files' : w.branch ? 'diff' : queueShown ? 'queue' : '';
  const tab = tabPicked === 'main' || has[tabPicked] ? tabPicked : 'main';
  // Last non-empty panel, so the single header toggle reopens where you left off.
  const [lastPanel, setLastPanel] = useState<Panel>('files');
  useEffect(() => {
    if (panel) setLastPanel(panel);
  }, [panel]);
  const [panelWidth, setPanelWidth] = useState(() => {
    try {
      const v = Number(localStorage.getItem('ah.panelWidth'));
      return Number.isFinite(v) && v > 0 ? Math.min(720, Math.max(280, v)) : DEFAULT_PANEL_WIDTH;
    } catch {
      return DEFAULT_PANEL_WIDTH;
    }
  });
  // A split mounts a fresh session per pane. The open tab is remembered in
  // ah.panel, but collapsed is not, so the panel would expand in every pane
  // just as the space gets tighter. Start collapsed; the toggle still opens it.
  const [panelCollapsed, setPanelCollapsed] = useState(() => !!panePath);
  // Open when the session opened: there already. Opened later: it slides out from the edge.
  const panelAtOpen = useRef(!!panel && !panelCollapsed);
  if (!panel || panelCollapsed) panelAtOpen.current = false;
  // Past-chats browser inside the chat panel; resets with the session.
  const [chatHistory, setChatHistory] = useState(false);
  // A search result can ask for one chat at one message (issue #9).
  const [chatJump, setChatJump] = useState<{ uid: string; msgId: number } | null>(null);
  const [keysPref, setKeysPref] = stored<'auto' | 'on' | 'off'>('ah.keys', 'auto');
  const [viewPref, setViewPref] = stored<View>('ah.view', defaultView());
  const [menu, setMenu] = useState(false);
  // "Open in Agent House" (openInApp.ts): asked once the menu first opens, on its own small chunk.
  const [inApp, setInApp] = useState<((hash: string) => void) | null>(null);
  useEffect(() => {
    if (!menu || inApp) return;
    let live = true;
    void import('./openInApp.ts').then(async (m) => {
      if ((await m.appOffered()) && live) setInApp(() => m.openInApp);
    });
    return () => {
      live = false;
    };
  }, [menu, inApp]);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const [forking, setForking] = useState(false);
  /** Continue in (server/portable): the agent chosen, while its dialog is open. */
  const [continuing, setContinuing] = useState<string | null>(null);
  /** This session's automatic recovery switch (server/recovery), read when its menu opens. */
  const [autoRecover, setAutoRecover] = useState(false);
  useEffect(() => {
    if (!menu || !there || !w.agent || !(features?.recovery ?? 0)) return;
    client.recovery(w.uid).then((r) => setAutoRecover(r.auto), () => {});
  }, [menu, there, w.uid, w.agent, client, features?.recovery]);
  const [branching, setBranching] = useState(false);
  const [movingSpace, setMovingSpace] = useState(false);
  const [sending, setSending] = useState(false);
  const [later, setLater] = useState(false);
  const [forksOpen, setForksOpen] = useState(false);
  /** The subagents dialog: closed, open, or open on a child (its ref or the call that spawned it). */
  const [subagents, setSubagents] = useState<{ open?: string } | null>(null);
  const openSubagent = useCallback((callId: string) => setSubagents({ open: callId }), []);
  const hostWindows = useMemo(() => windows.filter((x) => x.host === w.host), [windows, w.host]);
  const openHostSession = useCallback((uid: string) => onOpenKey?.(keyOnThisHost(uid)), [onOpenKey, w.host]);
  /** What the terminal has shown; true while the host is asked for it. */
  const [capture, setCapture] = useState<string | true | null>(null);
  const [focus, setFocus] = useState(0);
  const { name: agentName } = look(w.agent);
  // spaces 3: the Space it's in, never its project (shown beside it); an older host's sessions are in their project's.
  const spaced = (features?.spaces ?? 0) >= 3;
  const spaceName = w.space || (spaced ? null : w.project);
  const pull = usePull(client, w);
  // Where the session works, on a phone's second line: the machine when it's another, the Space (or project), its branch.
  const place = [w.runsOn?.name, spaceName ?? w.project, w.runsOn || !multiHost ? null : w.host].filter(Boolean).join(' · ');
  const chiefWorkers = w.supervision?.role === 'chief' ? workersOf(windows, w.uid, w.host) : [];
  const chiefUid = w.chief ?? w.supervision?.managedBy;
  const chiefManager = chiefUid ? windows.find((x) => x.host === w.host && x.uid === chiefUid) ?? null : null;
  const jumpToSpace = () => {
    if (!spaceName) return;
    window.dispatchEvent(new CustomEvent('ah:open-space', { detail: { name: spaceName, host: w.host } }));
  };

  // The home folder of another machine isn't this one's: it makes out its own ~.
  const abs = (p: string) => (p.startsWith('~') && !w.runsOn ? home + p.slice(1) : p);
  const views = viewsFor(w);
  const view: View = views.includes(viewPref) ? viewPref : 'terminal';
  // For callbacks that outlive this render (the keyboard claim runs across frames).
  const live = useRef({ view, status: w.status });
  live.current = { view, status: w.status };
  // Files dropped anywhere on the conversation wait in the composer, as pasted ones do.
  const composer = useRef<ComposerHandle>(null);
  const fileDrop = useFileDrop((files) => composer.current?.attach(files), view === 'gui');
  const Surface = surfaceFor(view);
  // A blank session offers the project's past ones; the one you pick takes its place.
  const resumer = useContext(ResumeContext);
  const recent = resumer && onOpenKey && w.agent && !w.launch ? recentFor(resumer.history, w) : [];
  const resumeRecent = async (h: HistoryItem) => {
    const take = resumer!.insteadOf(w);
    const key = await resumer!.resume(h);
    if (!key || !take(key)) return;
    // Nothing was said in it in the meantime: it would only be left behind, empty.
    if (live.current.status === 'idle' && !w.queued) resumer!.discard(w);
  };

  useEffect(() => {
    setTab('main');
    setRenaming(false);
    setChatHistory(false);
    setChatJump(null);
    try {
      const seqJump = JSON.parse(sessionStorage.getItem('ah.seqJump') ?? 'null');
      if (seqJump?.host === w.host && seqJump?.uid === w.uid) setViewPref('gui');
      const raw = sessionStorage.getItem('ah.chatJump');
      if (raw) {
        const jump = JSON.parse(raw) as { host?: string; uid?: string; msgId?: number };
        if (jump.host === w.host && jump.uid === w.uid && typeof jump.msgId === 'number') {
          sessionStorage.removeItem('ah.chatJump');
          setChatJump({ uid: jump.uid, msgId: jump.msgId });
          setChatHistory(true);
          setPanel('chat');
          setPanelCollapsed(false);
          setTab('chat');
        }
      }
    } catch {}
  }, [w.key]);
  // A link's place in this session (App's handLinkPlace: #<key>?view=&panel=&m=, as the app
  // copies it): its view, a panel beside it, and a message, reached as a search hit's is.
  useEffect(() => {
    const take = (place: LinkPlace) => {
      const stale = !(Date.now() - place.at < LINK_PLACE_TTL);
      if (place.key !== w.key && !stale) return;
      try {
        sessionStorage.removeItem('ah.linkPlace');
      } catch {}
      // Left by a link whose session never opened then: not this one's to take now.
      if (stale || place.key !== w.key) return;
      if (place.message != null) {
        setViewPref('gui');
        setTab('main');
        const jump = { host: w.host, uid: w.uid, seq: place.message };
        try {
          sessionStorage.setItem('ah.seqJump', JSON.stringify(jump));
        } catch {}
        window.dispatchEvent(new CustomEvent('ah:search-jump', { detail: jump }));
      } else if (place.view) setViewPref(place.view);
      if (place.panel) {
        setPanel(place.panel);
        setPanelCollapsed(false);
        // A phone shows a panel in the session's place: the message comes first.
        if (latest.current.narrow && place.message == null) setTab(place.panel);
      }
    };
    try {
      const kept = JSON.parse(sessionStorage.getItem('ah.linkPlace') ?? 'null') as LinkPlace | null;
      if (kept) take(kept);
    } catch {}
    const heard = (event: Event) => take((event as CustomEvent<LinkPlace>).detail);
    window.addEventListener('ah:link-place', heard);
    return () => window.removeEventListener('ah:link-place', heard);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [w.key]);
  useEffect(() => {
    const jump = (event: Event) => {
      const detail = (event as CustomEvent<{ host: string; uid: string; seq?: number; msgId?: number }>).detail;
      if (detail.host !== w.host || detail.uid !== w.uid) return;
      if (detail.seq != null) { setViewPref('gui'); setTab('main'); }
      if (detail.msgId != null) {
        sessionStorage.removeItem('ah.chatJump');
        setChatJump({ uid: w.uid, msgId: detail.msgId });
        setChatHistory(true); setPanel('chat'); setPanelCollapsed(false); setTab('chat');
      }
    };
    window.addEventListener('ah:search-jump', jump);
    return () => window.removeEventListener('ah:search-jump', jump);
  }, [w.host, w.uid]);
  // The terminal supplies its own input, so the graphical composer lives only
  // in the GUI view. "Reply" focuses whichever input is showing.
  const focusInput = () => {
    if (view === 'gui') setFocus((n) => n + 1);
    else surface.current?.focus();
  };
  /** Reply: a waiting session's answer controls first, else the input. */
  const reply = () => {
    setTab('main');
    wakes();
    if (w.status === 'waiting' && surface.current?.focusAsk?.()) return;
    focusInput();
  };
  useEffect(() => {
    if (replyKey) reply();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replyKey]);
  const keysEnabled = keysPref === 'on' || (keysPref === 'auto' && touch);
  const showKeys = keysEnabled && tab === 'main' && view === 'terminal';
  const elsewhere = others(w.devices);

  /**
   * Give the session the keyboard: its terminal, or in the GUI its composer. Claimed every
   * frame until it lands, because surfaces are lazy (the GUI may not be loaded yet, the
   * ref empty) and, during a view transition, the session you left still holds focus.
   * Never from a dialog or a field outside the workspace, which someone chose.
   * `typed`: only once a letter is typed, for a touch screen, where the box in focus brings its keyboard up.
   */
  function claimKeyboard(ms = 1500, typed = false): () => void {
    let wanted = !typed;
    const until = performance.now() + ms;
    const toAsk = broughtByKey();
    let raf = 0;
    // Once you act (a key, a click, a tap) and focus goes somewhere outside the session, it's
    // yours: the claim stands down, so a menu opened by a chord or the next row in the sidebar
    // isn't pulled back. Typing in the session keeps it watching for a remounting composer.
    let acted = steered();
    // Tab goes somewhere on purpose, past the page's last control too, where focus is on nothing.
    let tabbed = false;
    // A key held (Shift, or a screen reader's Ctrl and Option) is nothing done yet, and a capital may follow. But where
    // focus was then: gone from there to something outside, it was put there, by a screen reader or a click's own.
    let held: Element | null = null;
    const landed = (a = document.activeElement) => !!a && !!body.current?.contains(a) && a.getClientRects().length > 0;
    /** In a dialog, or a field outside the workspace, which someone chose. */
    const chosen = (a = document.activeElement) => !!a && a !== document.body && a.isConnected && !!(a.closest('dialog[open]') || (a.matches('input, textarea, select, [contenteditable="true"]') && !a.closest('.session-body, .pane')));
    // Letters typed before it has landed are for the session: they bring the keyboard along, to its
    // message rather than to a question, which no letter meant for a message may answer.
    const untake = typedGoesTo((paste, key) => {
      // Come by a key to a session that asks, a digit is meant for an answer: too early for that, it's for nobody. In the
      // message it would keep the keyboard from the question, and the next digit with it.
      if (!paste && toAsk && live.current.view === 'gui' && live.current.status === 'waiting' && /^\d$/.test(key)) return;
      // Pasted into a terminal it could run: only what's typed goes there.
      if (paste && live.current.view !== 'gui') return;
      if (acted || landed() || chosen() || document.querySelector('[data-focus-owner]')) return;
      if (live.current.view === 'gui') composer.current?.write();
      else focusSurface();
      acted = landed();
      wanted ||= acted;
    });
    const act = (e: Event) => {
      if (e instanceof KeyboardEvent && onlyHeld(e)) return void (held ??= document.activeElement);
      if (e instanceof KeyboardEvent && (writes(e) || pastes(e) || copies(e)) && !landed()) return;
      acted = true;
      tabbed = e instanceof KeyboardEvent && e.key === 'Tab';
    };
    window.addEventListener('keydown', act, true);
    window.addEventListener('pointerdown', act, true);
    const release = () => {
      cancelAnimationFrame(raf);
      untake();
      window.removeEventListener('keydown', act, true);
      window.removeEventListener('pointerdown', act, true);
    };
    // Watched until the deadline, not just until it lands: a surface still loading can
    // replace the element that took focus (the composer remounts once the feed is in).
    const claim = () => {
      // Not from under a press, which gives it back itself. Nor while it's being left, or something chosen in a dialog is
      // still to come: it would take back the keyboard that was just let go of. With its time up it stands down there: a
      // crowded machine's first frame since the dialog opened may come only then.
      if (pressingWords() || leaving() || document.querySelector('dialog[data-leaving]')) return performance.now() < until ? void (raf = requestAnimationFrame(claim)) : release();
      // A screen over the session (New session) owns the keyboard: stop, or keys
      // typed into it would land in this session's hidden terminal.
      if (document.querySelector('[data-focus-owner]')) return release();
      const a = document.activeElement as HTMLElement | null;
      if (!wanted) {
        if (acted) return release();
      } else if (!landed(a)) {
        if (tabbed) return release();
        if ((acted || (held && a !== held)) && a && a !== document.body && a.isConnected) return release();
        if (chosen(a)) return release();
        focusSurface(toAsk);
      } else if (toAsk && !acted && live.current.view === 'gui' && live.current.status === 'waiting' && !a!.closest('.ask-panel')) {
        // Landed in the composer while the question was still on its way (the feed loads
        // after it): the question takes the keyboard once it's there, as Reply would.
        surface.current?.focusAsk?.();
      }
      if (performance.now() < until) raf = requestAnimationFrame(claim);
      else release();
    };
    // At once when nothing has the keyboard: a page change holds back the next frame, and a letter typed until then is lost.
    // Not with a request there, which a digit would answer that much sooner.
    if (document.activeElement === document.body && live.current.status !== 'waiting') claim();
    else raf = requestAnimationFrame(claim);
    return release;
  }

  /** The session's input, now: true when the keyboard is in it. A waiting session's question only by a key (`toAsk`):
   *  who came with a pointer may be about to write, and a digit there would answer. */
  function focusSurface(toAsk = broughtByKey()): boolean {
    // In the GUI the composer is on the page before the (lazy) feed surface has loaded:
    // focus it directly, so keys typed right after the switch aren't lost. By a key, a
    // waiting session's answer controls come first, as Reply does.
    if (live.current.view === 'gui') {
      // Given to the question, it stays there: the surface's own focus is the composer.
      if (!(toAsk && live.current.status === 'waiting' && surface.current?.focusAsk?.())) composer.current?.focus();
    } else surface.current?.focus();
    const a = document.activeElement;
    return !!a && !!body.current?.contains(a);
  }

  // A question with the keyboard, on none of its answers yet: a letter is no answer, so it begins your message, and the
  // rest goes on there. A digit is the question's, too early or not. (Its own keys and shortcuts are taken by now; one still
  // held, as Reply's after its Ctrl and Alt, writes nothing.)
  // Not where a mouse left the keyboard: no key does anything there (pressAnswers.ts).
  useEffect(() => {
    const begin = (e: KeyboardEvent) => {
      const at = document.activeElement;
      if (e.defaultPrevented || e.repeat || !(writes(e) || pastes(e)) || /^\d$/.test(e.key)) return;
      if (live.current.view === 'gui' && at?.matches('.ask-panel') && !quiet(at) && body.current?.contains(at)) composer.current?.write();
    };
    window.addEventListener('keydown', begin);
    return () => window.removeEventListener('keydown', begin);
  }, []);

  // Moving between panes (App's focusPane) hands the keyboard over within the keystroke:
  // a key typed straight after it would otherwise reach the pane just left (its terminal)
  // before the next frame's claim.
  useEffect(() => {
    const el = body.current;
    if (!el || touch) return;
    const take = (e: Event) => {
      if (focusSurface(true)) e.preventDefault();
    };
    el.addEventListener('ah:take-keyboard', take);
    return () => el.removeEventListener('ah:take-keyboard', take);
  });

  /** Switch surfaces; the next one mounts fresh (and may still be loading). */
  const switchView = (next: View, focusAfter = false) => {
    setViewPref(next);
    setTab('main');
    if (focusAfter && !touch) claimKeyboard();
  };

  const toQuestions = () => {
    if (!viewsFor(w).includes('gui')) return void runCommand('go-inbox');
    leadTo(w.key);
    switchView('gui');
  };

  /** Open a side panel tab, expanding the panel when it was collapsed. */
  const openPanel = (p: Panel) => {
    setPanel(panel === p ? '' : p);
    setPanelCollapsed(false);
  };

  /** Dragging the panel's edge left (negative dx) widens it. */
  const resizePanel = (dx: number) => {
    const max = body.current ? Math.max(320, body.current.clientWidth * 0.7) : 720;
    setPanelWidth((prev) => {
      const next = Math.min(max, Math.max(280, prev - dx));
      try {
        localStorage.setItem('ah.panelWidth', String(Math.round(next)));
      } catch {}
      return next;
    });
  };

  // Keyboard resize (App's resize commands and resize mode) when there's no split.
  useEffect(() => {
    if (!active) return;
    const onResize = (e: Event) => {
      if (!panel || panelCollapsed || narrow) return;
      resizePanel((e as CustomEvent<number>).detail);
    };
    window.addEventListener('ah:resize-panel', onResize);
    return () => window.removeEventListener('ah:resize-panel', onResize);
  });

  const resetPanelWidth = () => {
    setPanelWidth(DEFAULT_PANEL_WIDTH);
    try {
      localStorage.setItem('ah.panelWidth', String(DEFAULT_PANEL_WIDTH));
    } catch {}
  };

  async function act(fn: () => Promise<unknown>) {
    setMenu(false);
    try {
      await fn();
    } catch (e) {
      showError(e);
    }
    refresh();
  }

  // Inline rename: clicking the title turns it into a field. Enter commits,
  // Escape cancels, leaving the field commits too.
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [nameSaving, setNameSaving] = useState(false);
  const renameCancelled = useRef(false);

  const startRename = () => {
    setNameDraft(w.name);
    renameCancelled.current = false;
    setRenaming(true);
    setMenu(false);
  };

  // The new name shows at once (the server confirms it on its next state) and goes back
  // if saving fails; either way the keyboard returns to the session.
  const [pendingName, setPendingName] = useState<string | null>(null);
  useEffect(() => {
    if (pendingName !== null && w.name === pendingName) setPendingName(null);
  }, [w.name, pendingName]);
  const backToSession = () => void claimKeyboard(600);

  async function commitRename() {
    const name = nameDraft.trim();
    if (nameSaving) return;
    setRenaming(false);
    backToSession();
    if (!name || name === w.name) return;
    setPendingName(name);
    setNameSaving(true);
    try {
      await client.rename(w.uid, name);
      refresh();
    } catch (e) {
      setPendingName(null);
      showError(e, "Couldn't rename");
    } finally {
      setNameSaving(false);
    }
  }

  const cancelRename = () => {
    renameCancelled.current = true;
    setRenaming(false);
    backToSession();
  };

  // Terminate kills the tmux window; stronger wording while it is working,
  // waiting, or holding queued prompts (F44).
  const kill = async () => {
    setMenu(false);
    if (await confirmTerminate(w)) onTerminate();
  };

  const comment = async (text: string) => onSent(await client.send(w.uid, text, true));

  // Session keys are the uid, host-prefixed for peers; a fork or relaunch on this
  // host shares the prefix of the session it came from.
  const keyOnThisHost = (uid: string) => w.key.slice(0, w.key.length - w.uid.length) + uid;
  const forked = (uid: string) => {
    setForking(false);
    refresh();
    if (onOpenKey) onOpenKey(keyOnThisHost(uid));
    else window.dispatchEvent(new CustomEvent('ah:toast', { detail: 'Fork started; find it in the sidebar' }));
  };

  useShortcutRevision();
  const since = workingSince(w);
  const diffTab = w.branch ? 'Diff' : null;
  // Desktop only: a phone would pop the software keyboard every time a session opens.
  // The keyboard belongs here once a session opens, so it is claimed every frame until it
  // lands: the surfaces are lazy (their ref is empty at first), and during the view
  // transition the session you left still holds focus. Never from a dialog or a field
  // somewhere else, which someone chose.
  // Opening is what claims: the first key from a keyboard joined to a tablet turns `touch`
  // off mid-session, and claiming then pulled that key's focus (a tab, a segment) into the composer.
  const touchNow = useRef(touch);
  touchNow.current = touch;
  useEffect(() => {
    if (!active) return;
    return claimKeyboard(1500, touchNow.current);
  }, [active, w.key]);
  useCommand('toggle-view', () => switchView(view === 'gui' ? 'terminal' : 'gui', true), active && views.length > 1);
  useCommand(
    'toggle-panel',
    () => {
      if (panel && !panelCollapsed) setPanelCollapsed(true);
      else if (panel) setPanelCollapsed(false);
      else {
        setPanel(lastPanel);
        setPanelCollapsed(false);
      }
    },
    active && !narrow,
  );
  useCommand('split-right', () => onSplit?.('right'), active && !!onSplit);
  useCommand('split-below', () => onSplit?.('below'), active && !!onSplit);
  useCommand('close-pane', () => onClosePane?.(), active && !!onClosePane);
  useCommand('replace-pane', () => onReplace?.(), active && !!onReplace);
  useCommand('terminate', () => {
    void kill();
  }, active);
  // The chord pressed twice doesn't answer the prompt that came in between. Nor is there a yes where what its card asks isn't in sight.
  const shown = useAskShown(w);
  const came = useAskCame(w);
  useCommand('approve', () => { if (mayAnswerFromAfar(shown, came) && surface.current?.seesAsk?.() !== false) onAnswer(w, 'approve'); }, active && w.answerable && w.status === 'waiting');
  useCommand('deny', () => { if (mayAnswerFromAfar(shown, came)) onAnswer(w, 'deny'); }, active && (w.answerable || !!w.denies) && w.status === 'waiting');
  useCommand('reply', reply, active);
  useCommand('focus-main', focusInput, active);

  // Every menu action is also a command, so the palette and chords reach it.
  const working = w.status === 'busy' || w.status === 'waiting';
  useCommand('interrupt', () => void client.interrupt(w.uid).then(() => onToast('Interrupted'), (e) => showError(e, "Couldn't interrupt")), active && working);
  useCommand(
    'send-now',
    () =>
      void (async () => {
        const [next] = await client.queue(w.uid);
        if (!next) return onToast('Nothing queued');
        await client.sendNow(w.uid, next.id);
        onToast('Sent the next queued message');
        refresh();
      })().catch(async (e) => {
        if (!offerTerminal(e, "Couldn't send now", () => switchView('terminal', true)) && !((features?.resumeInPlace ?? 0) > 0 && (await offerResume(e, () => client.resume(w.uid).finally(refresh))))) showError(e, "Couldn't send now");
      }),
    active && w.queued > 0,
  );
  useCommand(
    'clear-queue',
    () =>
      void act(async () => {
        if (await askConfirm({ title: `Cancel ${w.queued} queued message${w.queued === 1 ? '' : 's'}?`, confirm: 'Cancel them', cancel: 'Keep', danger: true })) await client.clearQueue(w.uid);
      }),
    active && w.queued > 0,
  );
  useCommand('rename', startRename, active && !renaming);
  useCommand('switch-branch', () => setBranching(true), active && there && !!w.branch);
  useCommand('fork', () => setForking(true), active && there && turns);
  const movable = !!actions?.movable(w.host, w.agent);
  useCommand('move-machine', () => actions?.move(w), active && movable);
  useCommand('send-to', () => setSending(true), active && !!w.feed);
  useCommand('pin', () => void act(() => client.pin(w.uid, !w.pinned)), active);
  // Its close (or collapse) button goes with it: the keyboard goes back to the session, not to the page
  // (no finger here, where the composer would raise the on-screen keyboard).
  const closePanel = () => {
    setPanel('');
    if (touch) return;
    requestAnimationFrame(() => {
      const a = document.activeElement;
      if (!a || a === document.body) focusSurface();
    });
  };
  const togglePanel = (p: Panel) => {
    if (narrow) setTab(tab === p ? 'main' : p);
    else openPanel(p);
  };
  useCommand('panel-terminal', () => togglePanel('terminal'), active && terminalSupported);
  useCommand('panel-diff', () => togglePanel('diff'), active && !!diffTab);
  useCommand('panel-files', () => togglePanel('files'), active && filesThere);
  useCommand('panel-chat', () => togglePanel('chat'), active && there);
  useCommand('panel-queue', () => togglePanel('queue'), active && queueShown);
  useCommand('panel-snapshots', () => togglePanel('snapshots'), active && has.snapshots);
  useCommand('panel-preview', () => togglePanel('preview'), active && there);
  useCommand('panel-stack', () => togglePanel('stack'), active && stackTab);
  // The box's Commits chip opens the panel they're listed in.
  useEffect(() => {
    const open = (e: Event) => {
      const d = (e as CustomEvent<{ uid: string; panel: Panel }>).detail;
      if (d.uid === w.uid && d.panel === 'stack' && stackTab) openPanel('stack');
    };
    window.addEventListener('ah:open-panel', open);
    return () => window.removeEventListener('ah:open-panel', open);
  });
  useCommand('copy-last', () => surface.current?.copyLast?.(), active && view === 'gui');
  useCommand('jump-latest', () => surface.current?.jumpLatest?.(), active && view === 'gui');
  useCommand('browse-messages', () => void surface.current?.browse?.(), active && view === 'gui');
  const stepsHidden = useStepsHidden();
  useCommand('toggle-steps', () => {
    toggleSteps();
    onToast(stepsHidden ? 'Showing steps' : 'Steps hidden: each run of tool calls is one line');
  }, active && view === 'gui');

  // Model and effort in the terminal view (the GUI's composer covers its own view).
  const launch = useLaunch({
    client,
    w,
    agent: w.agent,
    onNotice: onToast,
    onSent,
    onRelaunched: refresh,
  });
  useLaunchPalette(launch, active && view !== 'gui' && !!w.agent);
  const terminalPicker = (setting: 'model' | 'effort') =>
    launch.preset?.settingsCommands?.[setting] ? launch.openSettings(setting) : onToast(`Palette → Session → Model and effort lists the ${setting === 'model' ? 'models' : 'effort levels'}`);
  useCommand('pick-model', () => void terminalPicker('model'), active && view !== 'gui' && !!w.agent);
  useCommand('pick-effort', () => void terminalPicker('effort'), active && view !== 'gui' && !!w.agent);
  const showScrollback = () => {
    CaptureDialog.fetch();
    setCapture(true);
    // Called off meanwhile, it isn't shown.
    const got = (text: string | null) => setCapture((was) => was && text);
    void act(() => client.capture(w.uid).then(got, (e) => (got(null), Promise.reject(e))));
  };
  useCommand('scrollback', showScrollback, active);
  useCommand(
    'copy-attach',
    () =>
      void copyText(`ah attach ${w.uid}`).then((ok) => onToast(ok ? `Copied “ah attach ${w.uid}”` : "Couldn't copy")),
    // It attaches to this ah's own tmux.
    active && !w.runsOn,
  );
  useCommand('toggle-keys', () => setKeysPref(keysEnabled ? 'off' : 'on'), active && (view === 'terminal' || panel === 'terminal' || tab === 'terminal'));
  useCommand('session-menu', () => setMenu(true), active);

  // Continue in…: the same conversation, handed to another agent in a new session here.
  const agentsThere = actions?.agentsOn(w);
  const otherAgents = useContext(HostPresetsContext)(w.host, w.runsOn).filter((p) => there && (!agentsThere || agentsThere.includes(p.id)) && p.available && !p.hidden && p.command && p.id !== 'shell' && p.id !== w.agent);
  // The host carries it over itself (preview, lineage, a native copy where it can); a host
  // without portable conversations gets the earlier way: a new session primed by this page.
  function continueIn(preset: string) {
    if (!onStartSession) return;
    setContinuing(preset);
  }
  async function continueHere(preset: string) {
    if (!onStartSession) return;
    onToast('Reading the conversation…');
    // Loading that part and reading are one wait: it opens only for who is still here after both.
    let missing = false;
    const words = loadRetry(() => import('./handoff.ts'), (m) => !!m?.continuePrompt).then(
      (part) => part.continuePrompt(client, w),
      (e) => {
        missing = true;
        throw e;
      },
    );
    try {
      await onStartSession(words, preset);
    } catch (e) {
      if (missing) return showMissing(`Couldn’t continue in ${otherAgents.find((p) => p.id === preset)?.name ?? 'another agent'}`);
      showError(e, "Couldn't read the conversation");
    }
  }
  usePaletteProvider(
    'agents',
    () => otherAgents.map((p) => ({ key: `continue:${p.id}`, label: `Continue in ${p.name}`, agent: p.id, detail: 'A new session here, primed with this conversation', run: () => void continueIn(p.id) })),
    active && !!w.feed && !!onStartSession,
  );

  // Palette → Session → Turn and queue: each queued message, with what you can do to it.
  usePaletteProvider(
    'queue',
    async () => {
      const items = await client.queue(w.uid);
      const act = (fn: () => Promise<unknown>, done: string) => () =>
        void fn().then(
          () => {
            onToast(done);
            refresh();
          },
          (e) => showError(e, "Couldn't change the queue"),
        );
      return items.map((item, n) => {
        const first = item.text.split('\n')[0];
        return {
          key: `queued:${item.id}`,
          label: first.length > 70 ? `${first.slice(0, 69)}…` : first,
          icon: 'queue' as const,
          detail: n === 0 ? 'Queued · next' : `Queued · #${n + 1}`,
          children: [
            { key: 'send', label: 'Send now', icon: 'send' as const, detail: 'Stop the current turn and deliver this now', run: act(() => client.sendNow(w.uid, item.id), 'Sent') },
            {
              key: 'edit',
              label: 'Edit',
              icon: 'edit' as const,
              detail: 'Take it out of the queue and into the composer',
              run: () => void (async () => {
                // Its box on the page first: it takes the words, and their place in the queue.
                if (view !== 'gui') switchView('gui');
                if (!(await takeQueued(client, w.uid, item, placeOf(items, item.id), w.runsOn?.id))) return refresh();
                onToast('Back in the composer');
                refresh();
              })().catch((e) => showError(e, "Couldn't change the queue")),
            },
            { key: 'cancel', label: 'Cancel', icon: 'close' as const, detail: 'Drop this message', run: () => void removeQueued(client, canUndoDelete(features, 2), w.uid, item.id, refresh).then((said) => (said || onToast('Cancelled'), refresh()), (e) => showError(e, "Couldn't change the queue")) },
          ],
        };
      });
    },
    active && w.queued > 0,
  );

  const hasComposer = view === 'gui' && (narrow || tab !== 'terminal');
  const panelView = (p: Panel) => <Suspense fallback={<div className="panel-body" />}>{panelOf(p)}</Suspense>;
  const panelOf = (p: Panel) =>
    p === 'terminal' ? (
      <AttachedTerminalPanel
        key={w.key}
        w={w}
        client={client}
        refresh={refresh}
        showKeys={keysEnabled}
        focusOnOpen={active && !touch}
        // Something from it went into the box: the conversation, where the box is (a phone's panel steps aside).
        onChat={() => {
          setViewPref('gui');
          if (latest.current.narrow) setTab('main');
        }}
      />
    ) : p === 'queue' ? (
      hasComposer ? (
        <div className="queue-panel queue-dock">
          <div ref={setQueueSlot} />
          {w.queued > 0 && <button className="btn ghost small danger queue-clear-all" onClick={() => runCommand('clear-queue')}>Cancel all queued</button>}
        </div>
      ) : <QueuePanel client={client} uid={w.uid} undoes={canUndoDelete(features, 2)} canResume={(features?.resumeInPlace ?? 0) > 0} onChange={refresh} onShowTerminal={() => switchView('terminal', true)} />
    ) : p === 'snapshots' ? (
      <SnapshotsPanel client={client} w={w} onChange={refresh} />
    ) : p === 'preview' ? (
      <PreviewPanel client={client} uid={w.uid} />
    ) : p === 'diff' ? (
      <Suspense fallback={<div className="panel-body"><p className="panel-msg">Loading changes…</p></div>}>
        <ChangesPanel client={client} uid={w.uid} onComment={w.agent ? comment : undefined} />
      </Suspense>
    ) : p === 'stack' ? (
      <Suspense fallback={<div className="panel-body" />}>
        <StackPanel uid={w.uid} />
      </Suspense>
    ) : p === 'chat' ? (
      <Suspense fallback={<div className="panel-body" />}>
        {chatHistory ? <ChatHistory client={client} jump={chatJump} /> : <SideChat client={client} w={w} onSent={onSent} />}
      </Suspense>
    ) : (
      <FilesPanel
        key={client.machine}
        fs={client.fs}
        archives={(features?.fileArchives ?? 0) >= 1}
        start={abs(w.cwd)}
        cwd={abs(w.cwd)}
        agent={w.agent}
        onInsert={(text) => {
          setTab('main');
          surface.current?.insert(text);
        }}
      />
    );

  // The side panel's tabs, in one order everywhere: the first ones by name, the rest in its menu.
  const panels = (
    [
      ['diff', 'diff', diffTab, true],
      ['files', 'files', has.files, true],
      ['terminal', 'terminal', terminalSupported, true],
      ['preview', 'globe', has.preview, true],
      ['stack', 'stack', stackTab, false],
      ['chat', 'sparkle', has.chat, false],
      ['queue', 'queue', queueShown, false],
      ['snapshots', 'history', has.snapshots, false],
    ] as const
  )
    .filter(([, , shown]) => shown)
    .map(([id, icon, , main]) => ({ id, icon, main, label: id === 'terminal' ? 'Terminal' : L(`panel-${id}`) }));
  // The open one in view, in a panel too narrow for all their names.
  // Braces: scrolling returns a promise in newer browsers, which React would call as the effect's cleanup.
  useEffect(() => {
    body.current?.querySelector('.side-panel [role="tab"][aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [panel, panelCollapsed]);
  // The ··· menu (AhMenu): what this session can do, each item also a command (the palette, chords).
  const go = (fn: () => void) => () => {
    setMenu(false);
    fn();
  };
  const recovery: MenuEntry[] =
    there && w.agent && (features?.recovery ?? 0) > 0
      ? [
          ...(w.recovery && w.recovery.state !== 'resuming' && w.recovery.state !== 'needs_user' ? [{ id: 'recovery-retry', label: 'Go on now', onAction: () => void act(() => client.recoveryAction(w.uid, { action: 'retry' })) }] : []),
          ...(w.recovery && ['scheduled', 'waiting_capacity', 'recoverable'].includes(w.recovery.state) ? [{ id: 'recovery-pause', label: 'Pause recovery', onAction: () => void act(() => client.recoveryAction(w.uid, { action: 'pause' })) }] : []),
          ...(w.recovery?.state === 'stopped' ? [{ id: 'recovery-resume', label: 'Resume recovery', onAction: () => void act(() => client.recoveryAction(w.uid, { action: 'resume' })) }] : []),
          ...(w.recovery ? [{ id: 'recovery-cancel', label: 'Stop retrying', onAction: () => void act(() => client.recoveryAction(w.uid, { action: 'cancel' })) }] : []),
          {
            id: 'recovery-auto',
            label: 'Keep going after limits and crashes',
            checked: w.recovery?.auto ?? autoRecover,
            onAction: () => void act(async () => setAutoRecover((await client.recoveryAction(w.uid, { auto: !(w.recovery?.auto ?? autoRecover) })).auto)),
          },
        ]
      : [];
  const openSessionReview = async () => {
    if (!review || openingReview) return;
    if (review.fixing) return review.open(review.fixing.stackId, review.fixing.pr);
    if (review.link) return review.open(review.link.stackId, review.link.pr);
    if (review.layer) return review.open(review.layer.stackId, review.layer.pr);
    setOpeningReview(true);
    const still = review.fromHere();
    try {
      const out = await reviewCalls().openForSession(w.uid);
      if (out.created) window.dispatchEvent(new CustomEvent('ah:toast', { detail: 'Started review for this session' }));
      if (still()) review.open(out.stack.id, out.pr);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/no open pull request/i.test(msg)) {
        openPanel('stack');
        window.dispatchEvent(new CustomEvent('ah:toast', { detail: 'No open pull request for this session yet' }));
      } else {
        showError(e, "Couldn't open review");
      }
    } finally {
      setOpeningReview(false);
    }
  };
  // The branch's pull request and its review, in one place: what the review waits for when it waits for
  // something, else the pull request's number. GitHub, and starting a review, are in the menu.
  const inReview = !review
    ? null
    : review.fixing
      ? { at: review.fixing, tone: 'run', says: review.fixing.merge ? 'Merging' : review.fixing.count ? (review.fixing.phase === 'queued' || review.fixing.phase === 'delivered' ? `${review.fixing.count} ${review.fixing.phase === 'queued' ? 'queued' : 'sent'}` : `Fixing ${review.fixing.count}`) : null, title: 'Findings from Review, sent to this session' }
      : review.link
        ? {
            at: review.link,
            tone: review.link.readyToMerge ? 'done' : review.link.needsYou > 0 || review.link.status === 'rereview' ? 'request' : null,
            says: review.link.readyToMerge ? 'Ready to merge' : review.link.status === 'rereview' ? 'Re-review' : review.link.openFindings > 0 ? `${review.link.openFindings} comment${review.link.openFindings === 1 ? '' : 's'}` : null,
            title: `Open "${review.link.stackTitle}" in Review`,
          }
        : review.layer
          ? { at: review.layer, tone: null, says: null, title: `${review.layer.stackTitle}, in Review` }
          : null;
  const reviewName = inReview ? inReview.at.role || (inReview.at.pr ? `#${inReview.at.pr}` : 'Review') : null;
  const reviewLink = inReview ? (
    <button type="button" className="header-review" data-tone={inReview.tone ?? undefined} onClick={() => void openSessionReview()} title={inReview.title}>
      <Icon name="pull" size={13} />
      {[inReview.says, reviewName].filter(Boolean).join(' · ')}
    </button>
  ) : pull ? (
    <PullAnchor className="header-review" url={pull.url} number={pull.number} label={`Open #${pull.number} in Review`} from={w.uid}>
      <Icon name="pull" size={13} />#{pull.number}
    </PullAnchor>
  ) : null;

  // By what you'd come for: the session itself, its branch, handing it on, how it's shown. What the header and the
  // side panel already offer on a desktop (its branch, its review) isn't said again here; a phone's header has no
  // room for them, so there the menu is where they are. The panels are one line, on every device.
  const panelItems: MenuEntry[] = [
    ...(terminalSupported
      ? [
          {
            id: 'panel-terminal',
            label: 'Terminal',
            onAction: go(() => togglePanel('terminal')),
            end: w.terminal ? <span className={`terminal-indicator${w.terminal.busy ? ' busy' : ''}`} aria-hidden>●</span> : undefined,
          },
        ]
      : []),
    ...(diffTab && has.diff ? [{ id: 'panel-diff', label: L('panel-diff'), onAction: go(() => togglePanel('diff')), end: <ShortcutHint id="panel-diff" /> }] : []),
    ...(has.files ? [{ id: 'panel-files', label: L('panel-files'), onAction: go(() => togglePanel('files')), end: <ShortcutHint id="panel-files" /> }] : []),
    ...(has.preview ? [{ id: 'panel-preview', label: L('panel-preview'), onAction: go(() => togglePanel('preview')), end: <ShortcutHint id="panel-preview" /> }] : []),
    ...(stackTab && has.stack ? [{ id: 'panel-stack', label: L('panel-stack'), onAction: go(() => togglePanel('stack')), end: <ShortcutHint id="panel-stack" /> }] : []),
    ...(has.chat ? [{ id: 'panel-chat', label: L('panel-chat'), onAction: go(() => togglePanel('chat')), end: <ShortcutHint id="panel-chat" /> }] : []),
    ...(queueShown && has.queue
      ? [{ id: 'panel-queue', label: L('panel-queue'), onAction: go(() => togglePanel('queue')), end: <>{w.queued > 0 && <span className="menu-value">{w.queued}</span>}<ShortcutHint id="panel-queue" /></> }]
      : []),
    ...(has.snapshots ? [{ id: 'panel-snapshots', label: L('panel-snapshots'), onAction: go(() => togglePanel('snapshots')), end: <ShortcutHint id="panel-snapshots" /> }] : []),
  ];
  // At most ten at the first level, the frequent ones first; the rest one step further, by name.
  const reviewItem: MenuEntry[] =
    review && (narrow || !reviewLink) && (inReview || (w.branch && reviewable))
      ? [{ id: 'open-review', label: inReview || pull ? 'Open in Review' : 'Start a review', onAction: go(() => void openSessionReview()), disabled: openingReview, end: inReview?.says || reviewName || pull ? <span className="menu-value">{inReview?.says ?? reviewName ?? `#${pull!.number}`}</span> : undefined }]
      : [];
  const agents: MenuEntry[] =
    w.feed && onStartSession
      ? otherAgents.map((p) => ({ id: `continue-${p.id}`, label: otherAgents.length > 1 ? p.name : `Continue in ${p.name}`, ariaLabel: `Continue in ${p.name}`, icon: <AgentLogo id={p.id} size={narrow ? 20 : 16} />, onAction: go(() => void continueIn(p.id)) }))
      : [];
  const splits: MenuEntry[] = [
    ...(onSplit
      ? [
          { id: 'split-right', label: 'Split right', onAction: go(() => onSplit('right')), end: <ShortcutHint id="split-right" /> },
          { id: 'split-below', label: 'Split below', onAction: go(() => onSplit('below')), end: <ShortcutHint id="split-below" /> },
          ...(onFlipSplit ? [{ id: 'flip-split', label: 'Flip split', onAction: go(onFlipSplit), end: <ShortcutHint id="toggle-split" /> }] : []),
        ]
      : []),
    ...(onReplace ? [{ id: 'replace-pane', label: 'Replace pane…', onAction: go(onReplace), end: <ShortcutHint id="replace-pane" /> }] : []),
    ...(onClosePane ? [{ id: 'close-pane', label: 'Close pane', onAction: go(onClosePane), end: <ShortcutHint id="close-pane" /> }] : []),
  ];
  // Where it came from and who runs it: the header has where it works, and nothing else.
  const related: MenuEntry[] = [
    ...(chiefManager && onOpenKey ? [{ id: 'open-chief', label: 'Open its Chief', onAction: go(() => onOpenKey(chiefManager.key)), end: <span className="menu-value">{chiefManager.title || chiefManager.name}</span> }] : []),
    ...(w.continued
      ? [{ id: 'continued-from', label: `Continued from ${w.continued.kind === 'migration' ? (w.continued.fromHost ?? 'another host') : look(w.continued.fromHarness).name}`, detail: w.continued.fromTitle, disabled: !w.continued.fromUid || !onOpenKey, onAction: go(() => { if (w.continued?.fromUid) onOpenKey?.(keyOnThisHost(w.continued.fromUid)); }) }]
      : []),
    ...(w.fork?.parentTitle || (w.fork?.forks ?? 0) > 0
      ? [{ id: 'forks', label: 'Forks', detail: w.fork!.parentTitle ? `Fork of ${w.fork!.parentTitle}` : undefined, onAction: go(() => setForksOpen(true)), end: w.fork!.forks > 0 ? <span className="menu-value">{w.fork!.forks}</span> : undefined }]
      : []),
  ];
  const rest: MenuEntry[] = [
    ...(narrow ? [] : reviewItem),
    ...(narrow && spaceName ? [{ id: 'open-space', label: 'Open its Space', onAction: go(jumpToSpace), end: <span className="menu-value">{spaceName}</span> }] : []),
    ...(narrow && w.branch && there ? [{ id: 'switch-branch', label: L('switch-branch'), onAction: go(() => setBranching(true)), end: <span className="menu-value mono">{w.branch}</span> }] : []),
    ...(pull ? [{ id: 'open-github', label: 'Open on GitHub', onAction: go(() => void window.open(pull.url, '_blank', 'noopener,noreferrer')), end: <span className="menu-value">#{pull.number}</span> }] : []),
    // A message to this session at a time you pick: a job (server/jobs), as the app's Send Later.
    ...(w.agent && w.feed && (features?.jobs ?? 0) > 0 ? [{ id: 'send-later', label: 'Send later…', onAction: go(() => setLater(true)) }] : []),
    ...(w.queued > 0 ? [{ id: 'send-now', label: L('send-now'), onAction: go(() => runCommand('send-now')), end: <ShortcutHint id="send-now" /> }] : []),
    ...(movable ? [{ id: 'move-machine', label: L('move-machine'), onAction: go(() => actions!.move(w)), end: w.runsOn ? <span className="menu-value">{w.runsOn.name}</span> : undefined }] : []),
    // Its usage, per model, in a sheet (as the app's session menu has it): App shows it (web/SessionUsage.tsx).
    ...(w.agent && there ? [{ id: 'usage', label: 'Usage…', onAction: go(() => window.dispatchEvent(new CustomEvent('ah:session-usage', { detail: { uid: w.uid, host: w.host, title: w.title || w.name } }))) }] : []),
    ...recovery,
    { separator: true },
    { id: 'scrollback', label: 'Scrollback as text', onAction: showScrollback },
    ...(view === 'gui' ? [{ id: 'toggle-steps', label: `${stepsHidden ? 'Show' : 'Hide'} steps`, onAction: go(toggleSteps), end: <ShortcutHint id="toggle-steps" /> }] : []),
    ...(view === 'terminal' || panel === 'terminal' || tab === 'terminal'
      ? [{ id: 'toggle-keys', label: `${keysEnabled ? 'Hide' : 'Show'} on-screen keys`, onAction: go(() => setKeysPref(keysEnabled ? 'off' : 'on')), end: <ShortcutHint id="toggle-keys" /> }]
      : []),
    ...(inApp ? [{ id: 'open-in-app', label: 'Open in Agent House', onAction: go(() => inApp(`${w.key}?view=${view}`)) }] : []),
    ...(w.runsOn
      ? []
      : [
          {
            id: 'copy-attach',
            label: L('copy-attach'),
            onAction: go(() => void navigator.clipboard?.writeText(`ah attach ${w.uid}`).catch(() => {})),
            end: <span className="menu-value mono">ah attach {w.uid}</span>,
          },
        ]),
    { separator: true },
    // Everything else this session can do; on a touch screen, the palette's only way in.
    { id: 'all-commands', label: 'All commands…', onAction: go(() => runCommand('command-palette')), end: <ShortcutHint id="command-palette" /> },
  ];
  const menuItems: MenuEntry[] = [
    { id: 'rename', label: L('rename'), onAction: startRename, end: <ShortcutHint id="rename" /> },
    ...(turns && there ? [{ id: 'fork', label: L('fork'), onAction: go(() => setForking(true)), end: <ShortcutHint id="fork" /> }] : []),
    ...(w.feed ? [{ id: 'send-to', label: L('send-to'), onAction: go(() => setSending(true)), end: <ShortcutHint id="send-to" /> }] : []),
    { id: 'pin', label: w.pinned ? 'Unpin' : L('pin'), onAction: () => void act(() => client.pin(w.uid, !w.pinned)) },
    ...((features?.spaces ?? 0) >= 2 ? [{ id: 'move-space', label: 'Move to Space…', onAction: go(() => setMovingSpace(true)), end: w.space ? <span className="menu-value">{w.space}</span> : undefined }] : []),
    { separator: true },
    // A phone's header has no room for its review; on a desktop the header shows it.
    ...(narrow ? reviewItem : []),
    // One by its own name; more of them behind one line.
    ...under('related', 'Related sessions', related),
    ...under('panels', 'Open panel', panelItems),
    ...under('continue-in', 'Continue in', agents),
    ...under('split', 'Split', splits),
    ...under('more', 'More', rest),
    { separator: true },
    { id: 'terminate', label: L('terminate'), danger: true, onAction: () => void kill(), end: <ShortcutHint id="terminate" /> },
  ];

  // On a phone a panel is a sheet over the session (the app's), which stays under it: the page is always the session.
  const pageTab = narrow ? 'main' : tab;
  const inTerminal = view === 'terminal';
  // The request says it needs you, or "Question" at the foot when it's scrolled away: the title keeps the room.
  const saidBelow = pageTab === 'main' && !!w.ask;
  // Idle says nothing, and a reply that just came is on the page. Working is its ring and its clock.
  const word = statusWord(w);
  const itself =
    word === 'working' ? (
      <span className="session-state">
        {/* Seen on its mark's ring. */}
        <span className="sr-only">{word}</span>
        {/* The conversation has its own clock, on the line where it works. */}
        {since && inTerminal ? <WorkingTime since={since} /> : null}
      </span>
    ) : word === 'limited' || word === 'offline' || (word === 'needs you' && !saidBelow) ? (
      <StatusPill w={w} />
    ) : null;
  const state = w.setup?.state !== 'running' || w.setup.why ? itself : <Setup at="state" w={w} meanwhile={itself} />;

  const mobileGlass = narrow || touchScreen;
  const floatGlass = mobileGlass && view === 'gui' && pageTab === 'main';
  return (
    <>
      <MobileOverlay enabled={mobileGlass} edge="top" floating={floatGlass}>
      <header className="session-head">
        {/* The page's heading for a screen reader: the session in the pane you're in is the h1;
            another pane beside it is one of its sections. */}
        {active ? <h1 className="sr-only">{w.title}</h1> : <h2 className="sr-only">{w.title}</h2>}
        {narrow && (
          <button className="icon-btn" onClick={onBack} aria-label="Back" data-back>
            <Icon name="back" size={24} />
          </button>
        )}
        {!narrow && <SessionMark
          w={w}
          title={agentName}
          {...(panePath && {
            className: 'pane-drag',
            title: `${agentName}: drag to move this pane`,
            draggable: true,
            onDragStart: (e) => {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/ah-pane', panePath);
              onPaneDrag?.(true);
            },
            onDragEnd: () => onPaneDrag?.(false),
          })}
        />}
        <div className="session-title">
          <div className="session-line">
          {renaming ? (
            <input
              className="name editing"
              autoFocus
              value={nameDraft}
              disabled={nameSaving}
              maxLength={80}
              aria-label="Session name"
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setNameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitRename();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  cancelRename();
                }
              }}
              onBlur={() => {
                if (renameCancelled.current) {
                  renameCancelled.current = false;
                  return;
                }
                commitRename();
              }}
            />
          ) : (
            <button className="name" dir="auto" onClick={startRename} title="Rename">
              {pendingName ?? w.title}
            </button>
          )}
          {/* How it stands, right after the title; in the terminal, with Stop beside its clock. */}
          {state ?? (narrow && inReview?.says ? <span className="session-review" data-tone={inReview.tone ?? undefined}>{inReview.says}</span> : null)}
          {!narrow && inTerminal && w.status === 'busy' && there && (
            <button type="button" className="btn ghost small stop-btn" onClick={() => runCommand('interrupt')} title="Stop this turn (Esc)">
              <Icon name="stop" size={12} />Stop
            </button>
          )}
          {!narrow && inTerminal && w.queued > 0 && (
            <button className="pill queue-link" onClick={() => openPanel('queue')} title="Review queued messages">
              <QueueCount count={w.queued} />
            </button>
          )}
          {!narrow && w.recovery && (
            <span className={`pill recovery-pill ${w.recovery.state === 'needs_user' || w.recovery.state === 'failed' ? 'waiting' : ''}`} title={recoveryTitle(w.recovery)}>
              ↻ {recoveryWord(w.recovery)}
            </span>
          )}
          {w.setup && <Setup at="pill" w={w} narrow={narrow} held={!!state || !!inReview?.says} />}
          {!narrow && there && <SubagentsPill w={w} onOpen={() => setSubagents({})} />}
          </div>
          {/* Its mark, small, so the title has the whole line; and where it works: its machine when that's another, its project and branch. */}
          {narrow && (
            <span className="session-where">
              <SessionMark w={w} />
              <span className="session-location"><bdi>{place || (w.branch ? '' : agentName)}</bdi>{w.branch && <> <Icon name="branch" size={12} /> <bdi>{w.branch}</bdi></>}</span>
            </span>
          )}
        </div>
        {narrow ? (
          there && <SubagentsPill w={w} short onOpen={() => setSubagents({})} />
        ) : (
          // One quiet line under the title: where it works, and nothing else.
          <div className="session-meta">
            <div className="session-pills">
              {spaceName && (
                <button type="button" className="pill in-space" onClick={jumpToSpace} title={`Open ${spaceName}`}>
                  <span className="place-name" dir="auto">{spaceName}</span>
                </button>
              )}
              {w.project && w.project !== spaceName && <span className="pill" title={w.project}><span className="place-name" dir="auto">{w.project}</span></span>}
              {machineName(w, multiHost) && (
                <span className="pill" title={w.runsOn ? (w.runsOn.online ? `Runs on ${w.runsOn.name}` : `${w.runsOn.name} is unavailable${w.runsOn.lastSeenAt ? `, last seen ${age(w.runsOn.lastSeenAt) === 'now' ? 'just now' : age(w.runsOn.lastSeenAt)}` : ''}`) : undefined}>
                  <span className="place-name" dir="auto">{machineName(w, multiHost)}</span>
                </span>
              )}
            </div>
            {w.branch && (there ? <BranchPicker client={client} uid={w.uid} current={w.branch} onSwitched={refresh} /> : <span className="pill mono"><Icon name="branch" size={13} /> <span className="branch-name">{w.branch}</span></span>)}
          </div>
        )}
        {/* The trailing controls share one glass capsule, as iOS and macOS 26 group a bar's buttons. */}
        <div className="nav-group">
          {views.length > 1 &&
            (narrow ? (
              // A phone's bar has room for the view you aren't in: a tap goes there.
              <button className="icon-btn view-other" aria-label={`Show ${VIEW_LABEL[inTerminal ? 'gui' : 'terminal'].toLowerCase()}`} onClick={() => switchView(inTerminal ? 'gui' : 'terminal')}>
                <Icon name={inTerminal ? 'chat' : 'terminal'} size={20} />
              </button>
            ) : (
              <div className="view-toggle labels" role="group" aria-label="View">
                <Glide match="[aria-pressed='true']" className="thumb" />
                {views.map((v) => (
                  <button key={v} className={v === view ? 'on' : ''} aria-pressed={v === view} title={shortcutTitle(`${VIEW_LABEL[v]} view`, 'toggle-view')} onClick={() => switchView(v)}>
                    {VIEW_LABEL[v]}
                  </button>
                ))}
              </div>
            ))}
          {!narrow && reviewLink}
          {!narrow && (
            <button
              className="icon-btn"
              onClick={() => {
                if (panel && !panelCollapsed) setPanelCollapsed(true);
                else if (panel) setPanelCollapsed(false);
                else {
                  setPanel(lastPanel);
                  setPanelCollapsed(false);
                }
              }}
              aria-label="Toggle panel"
              aria-pressed={!!panel && !panelCollapsed}
              title={shortcutTitle(`Side panel: ${lastPanel}${w.queued > 0 ? ` (Queue ${w.queued})` : ''}`, 'toggle-panel')}
            >
              <Icon name={panel && !panelCollapsed ? 'panel-hide' : 'panel'} size={16} />
            </button>
          )}
          <div className="menu-wrap">
            <button ref={menuBtn} className="icon-btn" onClick={() => setMenu(!menu)} aria-label="More" title="More" aria-expanded={menu}>
              <Icon name="more" />
            </button>
            <AhMenu label="More" trigger={menuBtn} open={menu} onOpenChange={setMenu} sheet={narrow} items={elsewhere ? [{ section: `Also open on ${elsewhere}`, id: 'elsewhere', items: [] }, ...menuItems] : menuItems} />
          </div>
        </div>
      </header>

      <ChiefSubsessions w={w} hostWindows={hostWindows} onOpenKey={onOpenKey} onMention={view === 'gui' ? (uid) => composer.current?.insert(`#${uid}`) : undefined} />
      {w.setup && <Setup at="note" key={w.key} client={client} w={w} onTerminal={() => openPanel('terminal')} refresh={refresh} />}
      </MobileOverlay>
      <div className="session-body" ref={body}>
        <div className={`session-main${floatGlass ? ' mobile-chat' : ''}`} {...fileDrop.handlers}>
          <Suspense fallback={<div className="surface" />}>
            <Surface
              key={`${view}:${w.key}`}
              ref={surface}
              w={w}
              client={client}
              hidden={pageTab !== 'main'}
              showKeys={showKeys}
              onAnswer={onAnswer}
              onReply={focusInput}
              onUseTerminal={() => switchView('terminal', true)}
              onQuestions={toQuestions}
              refresh={refresh}
              recent={recent}
              onResume={recent.length ? (h) => void resumeRecent(h) : undefined}
              snippetRun={snippetRun}
              onOpenSubagent={there && w.subagents ? openSubagent : undefined}
              hostSessions={hostWindows}
              onOpenSession={onOpenKey ? openHostSession : undefined}
            />
          </Suspense>
          {!narrow && tab !== 'main' && <div className="session-main" style={{ minHeight: 0 }}>{panelView(tab)}</div>}
          {narrow && tab !== 'main' && (
            <Sheet label={tab === 'terminal' ? 'Terminal' : L(`panel-${tab}`)} className="panel-sheet" onClose={() => setTab('main')}>
              <div className="session-main" style={{ minHeight: 0, flex: 1 }}>{panelView(tab)}</div>
            </Sheet>
          )}
          {hasComposer && (
            <MobileOverlay enabled={mobileGlass} edge="bottom" floating={floatGlass}>
            <ComposerBar queueSlot={queueSlot} ref={composer} compact={narrow || touchScreen} client={client} target={w.uid} agent={w.agent} w={w} onSent={onSent} onChange={refresh} focusKey={focus} active={active}
              sessions={hostWindows}
              onSettingsOpen={() => switchView('terminal', true)}
              onShowTerminal={() => switchView('terminal', true)}
              onRelaunched={refresh} />
            </MobileOverlay>
          )}
          {fileDrop.over && <div className="drop-hint">Drop to attach to your message</div>}
        </div>

        {!narrow && panel && !panelCollapsed && (panel === 'terminal' || panel === 'files' || panel === 'chat' || panel === 'queue' || panel === 'snapshots' || panel === 'preview' || panel === 'stack' || diffTab) && (
          <>
            <PanelDivider onResize={resizePanel} onReset={resetPanelWidth} />
              <aside className={`side-panel ${panelAtOpen.current ? '' : 'arrive'}`} style={{ width: panelWidth }}>
                <div className="tabs" data-rove>
                  {/* The panels you go between, by name; the others in a menu, and beside them while open.
                      In a narrow panel the names scroll; the buttons on the right always stay. */}
                  <div className="tabs-scroll" role="tablist" aria-label="Side panels">
                    <Glide match="[aria-selected='true']" />
                    {panels.filter((p) => p.main || p.id === panel || (p.id === 'queue' && w.queued > 0)).map(({ id, label }) => (
                      <button key={id} role="tab" aria-selected={panel === id} title={shortcutTitle(label, `panel-${id}`)} className="panel-tab" onClick={() => setPanel(id)}>
                        {label}
                        {id === 'queue' && w.queued > 0 && <span className="panel-count">{w.queued}</span>}
                      </button>
                    ))}
                  </div>
                  {panels.some((p) => !p.main) && (
                    <Popover className="icon-btn small" title="More panels" label={<Icon name="more" size={16} />} up={false} align="right" menu="More panels">
                      {(close) => (
                        <div className="picker panel-menu">
                          {panels.filter((p) => !p.main).map(({ id, icon, label }) => (
                            <button key={id} type="button" role="menuitem" aria-current={panel === id || undefined} onClick={() => { close(); setPanel(id); }}>
                              <Icon name={icon} size={16} />
                              <span>{label}</span>
                              <ShortcutHint id={`panel-${id}`} />
                            </button>
                          ))}
                        </div>
                      )}
                    </Popover>
                  )}
                  {panel === 'chat' && (
                    <button
                      className="icon-btn small"
                      onClick={() => setChatHistory(!chatHistory)}
                      aria-label={chatHistory ? 'Back to current chat' : 'Past chats'}
                      aria-pressed={chatHistory}
                      title={chatHistory ? 'Back to current chat' : 'Past chats'}
                    >
                      <Icon name="history" size={14} />
                    </button>
                  )}
                  <button className="icon-btn small" onClick={() => closePanel()} aria-label="Close panel" title="Close panel">
                    <Icon name="close" size={14} />
                  </button>
                </div>
                {panelView(panel)}
              </aside>
          </>
        )}
      </div>

      {capture === true && <Coming onClose={() => setCapture(null)} />}
      {typeof capture === 'string' && <Suspense fallback={<Coming onClose={() => setCapture(null)} />}><CaptureDialog text={capture} onClose={() => setCapture(null)} /></Suspense>}
      {movingSpace && (
        <Suspense fallback={<Coming onClose={() => setMovingSpace(false)} />}>
        <MoveToSpaceDialog
          client={client}
          host={w.host}
          uid={w.uid}
          title={w.title || w.name}
          current={w.space ?? null}
          projectPath={w.projectPath}
          home={home}
          spaced={spaced}
          onClose={() => setMovingSpace(false)}
          onMoved={() => void refresh()}
        />
        </Suspense>
      )}
      <Suspense fallback={<Coming onClose={() => (setBranching(false), setForking(false), setContinuing(null), setLater(false), setSending(false), setSubagents(null), setForksOpen(false))} />}>
      {branching && w.branch && <BranchSheet client={client} uid={w.uid} branch={w.branch} onSwitched={refresh} onClose={() => setBranching(false)} />}
      {forking && (
        <ForkDialog client={client} target={{ ref: w.uid, host: w.host, runsOn: w.runsOn, harness: w.agent, title: w.title }} onClose={() => setForking(false)} onForked={forked} />
      )}
      {continuing && (
        <ContinueDialog
          client={client}
          target={{ ref: w.uid, host: w.host, runsOn: w.runsOn, harness: w.agent, title: w.title }}
          to={continuing}
          onClose={() => setContinuing(null)}
          onUnsupported={() => {
            const to = continuing;
            setContinuing(null);
            void continueHere(to);
          }}
          onContinued={(uid) => {
            setContinuing(null);
            refresh();
            if (onOpenKey) onOpenKey(keyOnThisHost(uid));
          }}
        />
      )}
      {later && <SendLater client={client} uid={w.uid} title={w.title || w.name} onClose={() => setLater(false)} />}
      {sending && (
        <SendToDialog
          client={client}
          clientFor={clientFor}
          source={w}
          windows={windows}
          multiHost={multiHost}
          onClose={() => setSending(false)}
          onSent={onSent}
          onNewSession={(prompt) => void onStartSession?.(prompt)}
        />
      )}
      {there && subagents && <SubagentsDialog w={w} client={client} open={subagents.open} onClose={() => setSubagents(null)} />}
      {forksOpen && (
        <ForksDialog
          client={client}
          w={w}
          onClose={() => setForksOpen(false)}
          onOpen={
            onOpenKey
              ? (key) => {
                  setForksOpen(false);
                  onOpenKey(key);
                }
              : undefined
          }
          onSplitWith={
            onSplitWith
              ? (key) => {
                  setForksOpen(false);
                  onSplitWith(key);
                }
              : undefined
          }
        />
      )}
      </Suspense>
    </>
  );
}

/** A recovery as a few words for the header pill. */
function recoveryWord(r: Recovery): string {
  const at = r.nextAttemptAt ?? r.resetsAt;
  const time = at ? clock(at * 1000) : null;
  switch (r.state) {
    case 'scheduled':
      return time ? `going on at ${time}` : 'going on soon';
    case 'waiting_capacity':
      return time ? `limited until ${time}` : 'limited';
    case 'resuming':
      return 'picking up';
    case 'needs_user':
      return r.reason === 'credentials' ? 'sign in again' : 'needs you';
    case 'failed':
      return 'kept failing';
    case 'stopped':
      return 'recovery paused';
    default:
      return r.reason === 'process_exit' ? 'stopped unexpectedly' : 'stopped';
  }
}

function recoveryTitle(r: Recovery): string {
  return `${r.evidence}${r.attempts ? `\nAttempts: ${r.attempts} of ${r.maxAttempts}` : ''}${r.auto ? '' : '\nAutomatic recovery is off for this session (session menu).'}`;
}

/** Who needs you first, then who is working, then the rest, each in the host's order. */
const WORKER_RANK: Record<string, number> = { waiting: 0, busy: 1, attention: 2 };

/**
 * The bar under a Chief's header: its workers, or the Chief that manages this session. One line
 * that scrolls sideways, those that need you or are working first; "All" wraps it to show every
 * worker at once. Sixteen workers wrapped by default took five rows over the conversation.
 */
function ChiefSubsessions({ w, hostWindows, onOpenKey, onMention }: { w: Win; hostWindows: Win[]; onOpenKey?: (key: string) => void; onMention?: (uid: string) => void }) {
  const [all, setAll] = useState(false);
  const subSessions =
    w.supervision?.role === 'chief'
      ? workersOf(hostWindows, w.uid, w.host)
          .map((x, i) => ({ x, i }))
          .sort((a, b) => (WORKER_RANK[a.x.status] ?? 3) - (WORKER_RANK[b.x.status] ?? 3) || a.i - b.i)
          .map(({ x }) => x)
      : [];
  const managerUid = w.chief ?? w.supervision?.managedBy;
  const manager = managerUid ? hostWindows.find((x) => x.uid === managerUid) : undefined;
  if (!subSessions.length && !manager) return null;
  return (
    <div className={`chief-subsessions-bar${all ? ' all' : ''}${subSessions.length ? '' : ' manager-only'}`} aria-label={subSessions.length ? 'Managed sub-sessions' : 'Supervisor'}>
      {manager && (
        <div className="subsessions-group">
          <span className="subsessions-label">Managed by</span>
          <button
            type="button"
            className="worker-chip"
            disabled={!onOpenKey}
            onClick={() => onOpenKey?.(manager.key)}
            title={`Open Chief ${manager.title || manager.name}`}
          >
            <StatusDot w={manager} />
            <span>♛ {manager.title || manager.name}</span>
          </button>
        </div>
      )}
      {subSessions.length > 0 && (
        <>
          <span className="subsessions-label">Sub-sessions ({subSessions.length})</span>
          <div className="subsessions-group subsessions-list">
            {subSessions.map((sub) => (
              <span key={sub.key} className="subsession-chip-wrap">
                <button
                  type="button"
                  className="worker-chip"
                  disabled={!onOpenKey}
                  onClick={() => onOpenKey?.(sub.key)}
                  title={`Open ${sub.title || sub.name} (${sub.uid})`}
                >
                  <StatusDot w={sub} />
                  <span className="worker-chip-name">{sub.title || sub.name}</span>
                </button>
                {onMention && (
                  <button
                    type="button"
                    className="subsession-mention-btn"
                    onClick={() => onMention(sub.uid)}
                    title={`Reference #${sub.uid} in chat`}
                    aria-label={`Reference ${sub.title || sub.name} in chat`}
                  >
                    #
                  </button>
                )}
              </span>
            ))}
          </div>
          {subSessions.length > 3 && (
            <button type="button" className="subsessions-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
              {all ? 'Less' : 'All'}
            </button>
          )}
        </>
      )}
    </div>
  );
}
