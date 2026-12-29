import { ComposerBar } from './Composer.tsx';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { lazyRetry } from './hostReach.ts';
import { withGuiStyles } from './gui/styles.ts';
import { ConfirmButton } from './ConfirmButton.tsx';
import { Glide } from './Glide.tsx';
import { Icon, type IconName } from './icons.tsx';
import { AgentLogo } from './logos.tsx';
import { Markdown } from './Markdown.tsx';
import { handoffText } from './NoteActions.tsx';
import { focusWhenThere } from './keepKeyboard.ts';
import { holdKeyboard } from './holdKeyboard.ts';
import { noteTitle, type Note, type NotesBook } from './notes.ts';
import { age, look } from './agents.ts';
import { frontAgents } from './frontAgents.ts';
import { useKeepChosen } from './heldList.ts';
import {
  ApiError,
  waitForWindow,
  type FleetTask,
  type FleetTaskStatus,
  type HostApi,
  type Job,
  type MemoryFile,
  type SpaceContext,
  type SpaceView,
  type State,
  type Win,
} from './api.ts';
import { askConfirm, canUndoDelete, offerUndo } from './ask.tsx';
import { sayNotStarted } from './askMore.ts';
import { CopyButton } from './CopyButton.tsx';
import { copyText } from './selection.ts';
import { errorText } from './errors.ts';
import { sendAgain } from './outbox.ts';
import { leaveDraft } from './useDraftSync.ts';
import { keepOther } from './words.ts';
import { SheetBar } from './sheet.tsx';
import { useAhDialog } from './dialog.tsx';
import { AhMenu, type MenuAction, type MenuEntry } from './AhMenu.tsx';
import { buildSpaceChiefBrief, checkWords, doneButFailed, expandSpacePath, notesInSpace, taskClosed, tasksInOrder, unmanagedInSpace } from './spacePortal.ts';
import { chiefsInSpace, workersOf } from './spaceWins.ts';
import { statusWord } from './status.ts';
import { useNotes } from './useNotes.ts';
import { catalogOf } from './presets.ts';
import { MACHINE_GONE, PICK_MACHINE, cantStart, machinesOf } from './machines.ts';
import { MachineSelect } from './MachineSelect.tsx';
import { Presses, folderOn, lastPlace, mayHaveStarted, onMachine, type LastPlace } from './newPlace.ts';
import { StatusDot } from './states.tsx';
import { EmptyState, Loading } from './loadingStates.tsx';
import { ReadFailed } from './review/ReadFailed.tsx';

// The file browser, as Session.tsx loads it: when it's shown, not with the page.
const FilesPanel = lazyRetry(() => import('./Files.tsx').then((m) => ({ default: m.FilesPanel })));
const FilePreview = lazyRetry(() => withGuiStyles(import('./FilePreview.tsx')).then((m) => ({ default: m.FilePreview })));
// Its notes are the Notes page's rows and editor: with that page's code, when the tab shows.
const SpaceNotesPane = lazyRetry(() => import('./SpaceNotes.tsx').then((m) => ({ default: m.SpaceNotesPane })));

/** What the Space's list shows: its sessions, or its notes. */
export type PortalTab = 'overview' | 'notes';
/** What the Space's menu opens over its list (a sheet each), or does (a new note). */
export type SpaceTool = 'files' | 'tasks' | 'memory' | 'context' | 'chief' | 'note';

const toast = (text: string) => window.dispatchEvent(new CustomEvent('ah:toast', { detail: text }));

/**
 * Send to Chief's hand-off ids, per note, Chief and words, kept until the host says for certain
 * what became of one (delivered, queued, failed). Pressed again after an answer that never came
 * or an uncertain one, it's the same hand-off, which the host never delivers twice.
 */
const chiefHandoffs = new Map<string, string>();

/**
 * Hands a note to a Chief and says what the host answers (its `outcome`, as Send to… does): on
 * the note only once it's there. Too long to type, it goes as a file of it. `resend`: the same
 * hand-off, sent again because you said so.
 */
async function sendToChief(client: HostApi, features: State['features'], book: NotesBook, host: string, note: Note, chief: Win, resend = false): Promise<void> {
  const key = `${host}\n${note.id}\n${chief.uid}\n${note.markdown}`;
  let id = chiefHandoffs.get(key);
  if (!id) chiefHandoffs.set(key, (id = crypto.randomUUID()));
  try {
    const text = await handoffText(note, client, chief, features);
    const h = await client.handNote({ id, noteId: note.id, revision: note.revision, target: chief.uid, text, ...(resend ? { resend: true } : {}) });
    if (h.outcome !== 'uncertain') chiefHandoffs.delete(key);
    if (h.outcome === 'failed') {
      toast(h.error ? `It didn't reach ${chief.title}: ${h.error}` : `It didn't reach ${chief.title}. Nothing was sent; try again.`);
      return;
    }
    if (h.outcome === 'uncertain') {
      // Cut off mid-send: the host can't tell whether it went. Sent again only when asked, as
      // the same hand-off (the host never delivers one id twice on its own).
      const again = await askConfirm({ title: `“${noteTitle(note)}” may have reached ${chief.title}`, body: "The host can't tell whether it went. Send it again?", confirm: 'Send again' });
      if (again) await sendToChief(client, features, book, host, note, chief, true);
      return;
    }
    book.recordSession(note.id, { uid: chief.uid, host, title: chief.title, via: 'handoff', at: Math.floor(Date.now() / 1000) });
    toast(h.outcome === 'queued' ? `Queued "${noteTitle(note)}" for ${chief.title}` : `Sent "${noteTitle(note)}" to ${chief.title}`);
  } catch (e) {
    toast(errorText(e));
  }
}

/** Each Space's tab as it was left, so coming Back from a note opened from it finds its notes. */
const lastTab = new Map<string, PortalTab>();

const TASK_STATUSES: Array<{ id: FleetTaskStatus; label: string }> = [
  { id: 'todo', label: 'To do' },
  { id: 'in_progress', label: 'In progress' },
  { id: 'blocked', label: 'Blocked' },
  { id: 'in_review', label: 'In review' },
  { id: 'done', label: 'Done' },
  { id: 'cancelled', label: 'Cancelled' },
];

const PRIORITIES: Array<{ value: number; label: string }> = [
  { value: 0, label: 'P0 Urgent' },
  { value: 1, label: 'P1 High' },
  { value: 2, label: 'P2 Normal' },
  { value: 3, label: 'P3 Low' },
];

type Props = {
  space: SpaceView | null;
  spaceName: string;
  host: string;
  home: string;
  /** Live sessions belonging to this Space. */
  windows: Win[];
  /** All live sessions on this host (for resolving workers & cross-space chiefs). */
  allWindows: Win[];
  /** Merged state (all hosts, for cross-host navigation & notes). */
  state: State;
  /** The selected Space's own host state (its features, presets, home, defaultSession, fleet revision). */
  hostState?: State;
  client: HostApi;
  narrow: boolean;
  onOpen: (w: Win) => void;
  onOpenKey: (key: string) => void;
  /** Asked now, it says later whether you're still where you are (App.tsx). */
  fromHere?: () => () => boolean;
  onNewSession: () => void;
  /** A session started from one of its notes (the note its first message). */
  onNoteSession: (o: { cwd?: string; host?: string; prompt: string; noteId: string }) => void;
  /** A note on the Notes page: a phone opens one there, a step Back returns from. */
  onOpenNote: (id: string, o?: { focus?: boolean }) => void;
  /** What the Space's menu (in the page's header) asked for; null once it's closed. */
  tool: SpaceTool | null;
  onTool: (tool: SpaceTool | null) => void;
  refresh: (host?: string) => Promise<State | null>;
  /** Overview session cards & rows rendered by Inbox. */
  /** Which of its sessions are shown: the Inbox's own button, beside the switch. */
  filter: React.ReactNode;
  children: React.ReactNode;
};

/** What a Space offers, for its menu and its page alike. */
export function spaceAbilities({ space, spaceName, host, home, windows, allWindows, hostState }: { space: SpaceView | null; spaceName: string; host: string; home: string; windows: Win[]; allWindows: Win[]; hostState: State }) {
  const absPath = expandSpacePath(space?.path ?? windows[0]?.projectPath ?? null, home);
  const contextAbsPath = expandSpacePath(space?.contextPath ?? space?.path ?? windows[0]?.projectPath ?? null, home);
  const plain = space?.kind === 'space';
  // A spaces 3 host says which Space each session is in; a project is never one.
  const spaced = (hostState.features?.spaces ?? 0) >= 3;
  return {
    absPath,
    contextAbsPath,
    filesRoot: absPath ?? contextAbsPath,
    plain,
    spaced,
    chiefs: chiefsInSpace(allWindows, spaceName, host, spaced),
    supportsFleet: (hostState.features?.fleet ?? 0) > 0,
    supportsSupervision: (hostState.features?.supervision ?? 0) > 0,
    // Its Chief owns its sessions by itself: nothing to adopt.
    chiefOwnsSpace: (hostState.features?.spaceChief ?? 0) > 0,
    supportsSpaceContext: plain || (hostState.features?.spaces ?? 0) >= 2,
  };
}

/**
 * The shown Space's own things, in the page's header beside New session: its Files, Tasks
 * and Knowledge, the context its agents read, a new note, a Chief of Staff, and its settings.
 * They used to fill the top of its page, before a single session. A desktop's drops from the
 * button; a phone's is an action sheet, as its other menus are.
 */
export function SpaceMenu({ spaceName, path, abilities, narrow, onTool, onSettings }: { spaceName: string; path: string | null; abilities: ReturnType<typeof spaceAbilities>; narrow: boolean; onTool: (tool: SpaceTool) => void; onSettings?: () => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const a = abilities;
  const item = (label: string, icon: IconName, run: () => void): MenuAction => ({ id: label, label, onAction: run, end: <Icon name={icon} size={15} /> });
  const tools = [
    a.filesRoot && item('Files', 'files', () => onTool('files')),
    a.supportsFleet && item('Tasks', 'queue', () => onTool('tasks')),
    a.supportsSpaceContext && item('Knowledge', 'sparkle', () => onTool('memory')),
    a.supportsSpaceContext && item('Context', 'view', () => onTool('context')),
  ].filter((x): x is MenuAction => !!x);
  const items: MenuEntry[] = [
    // The Space's own folder heads its tools: its preferences, memory and artifacts.
    ...(path ? [{ section: path, id: 'space-path', labelClassName: 'space-menu-path', labelTitle: "The Space's own folder: its preferences, memory and artifacts", items: tools }] : tools),
    { separator: true },
    ...(a.absPath ? [item('New note', 'note', () => onTool('note'))] : []),
    ...(a.supportsSupervision ? [item(a.chiefs.length ? 'Another Chief of Staff…' : 'Start Chief of Staff…', 'flag', () => onTool('chief'))] : []),
    ...(onSettings ? [item('Space settings…', 'gear', onSettings)] : []),
  ];
  return (
    <span className="menu-wrap space-menu-wrap">
      <button ref={button} type="button" className={narrow ? 'icon-btn round' : 'icon-btn'} aria-haspopup="menu" aria-expanded={open} aria-label={`${spaceName} Space`} title={`${spaceName}: files, tasks, knowledge, Chief of Staff, settings`} onClick={() => setOpen(!open)}>
        <Icon name="stack" size={narrow ? 19 : 18} />
      </button>
      <AhMenu label={`${spaceName} Space`} trigger={button} open={open} onOpenChange={setOpen} sheet={narrow} items={items} className="space-menu" />
    </span>
  );
}

/**
 * Space Portal: transforms selecting a Space into entering its own workspace world—
 * with its Chief(s) of Staff, Space-scoped Notes, Space Files & Artifacts, Space Tasks,
 * and (for plain Spaces) Preferences & Memory. Its sessions come first, a Sessions · Notes
 * switch over them; the rest is the Space's menu's (SpaceMenu), each in a sheet.
 */
export function SpacePortal({
  space,
  spaceName,
  host,
  home,
  windows,
  allWindows,
  state,
  hostState,
  client,
  narrow,
  onOpen,
  onOpenKey,
  fromHere,
  onNewSession,
  onNoteSession,
  onOpenNote,
  tool,
  onTool,
  refresh,
  filter,
  children,
}: Props) {
  const effectiveHostState = hostState ?? state;
  const tabKey = `${host}\n${spaceName}`;
  const shown = useRef<string | null>(tabKey);
  useEffect(() => {
    shown.current = tabKey;
    return () => void (shown.current = null);
  }, [tabKey]);
  const [tab, setTabState] = useState<PortalTab>(() => lastTab.get(tabKey) ?? 'overview');
  const setTab = (t: PortalTab) => {
    lastTab.set(tabKey, t);
    setTabState(t);
  };
  const [tasks, setTasks] = useState<FleetTask[]>([]);
  const [tasksLoaded, setTasksLoaded] = useState(false);
  const [taskError, setTaskError] = useState<string | null>(null);

  // Reset to Overview and clear stale Space task state when switching Spaces.
  useEffect(() => {
    setTabState(lastTab.get(tabKey) ?? 'overview');
    setTasks([]);
    setTasksLoaded(false);
    setTaskError(null);
  }, [host, spaceName]);

  const { absPath, contextAbsPath, filesRoot, plain, spaced, chiefs, supportsFleet, supportsSupervision, chiefOwnsSpace, supportsSpaceContext } = spaceAbilities({ space, spaceName, host, home, windows, allWindows, hostState: effectiveHostState });
  // The one files go to: the first there was, or the one you picked. Its session ended: no other takes its place.
  const [chiefFor, setChiefFor] = useState<{ space: string; uid: string; title: string } | null>(null);
  const spaceKey = `${host}/${spaceName}`;
  const heldChief = chiefFor?.space === spaceKey ? chiefFor : null;
  // Its last Chief gone while the host answers: the next one started is simply the one.
  if (heldChief && !chiefs.length && allWindows.some((w) => w.host === host)) setChiefFor(null);
  if (!heldChief && chiefs[0]) setChiefFor({ space: spaceKey, uid: chiefs[0].uid, title: chiefs[0].title || chiefs[0].name });
  const activeChief = chiefs.find((c) => c.uid === heldChief?.uid) ?? null;
  // An older host's Chief takes only the sessions it's given.
  const unmanaged = chiefOwnsSpace ? [] : unmanagedInSpace(windows, spaceName, host, spaced);
  const fleetRevision = effectiveHostState.fleet?.revision ?? 0;

  const book = useNotes();
  const spaceNotes = notesInSpace(book.list(), host, absPath, home, spaced ? (space?.projects ?? []) : []);
  const [openNoteId, setOpenNoteId] = useState<string | null>(null);
  const taskReqId = useRef(0);

  const loadTasks = useCallback(() => {
    if (!supportsFleet) return;
    const reqId = ++taskReqId.current;
    client
      .fleetTasks({ space: spaceName })
      .then((r) => {
        if (taskReqId.current !== reqId) return;
        setTasks(r.tasks);
        setTasksLoaded(true);
        setTaskError(null);
      })
      .catch((err) => {
        if (taskReqId.current !== reqId) return;
        setTaskError(errorText(err));
        setTasksLoaded(true);
      });
  }, [client, spaceName, supportsFleet]);

  useEffect(() => {
    loadTasks();
  }, [loadTasks, tool, fleetRevision]);

  const createSpaceNote = () => {
    if (!absPath) return toast('This Space has no folder on disk yet.');
    // Inside the tap, so a phone's keyboard comes up for the note that mounts after it.
    holdKeyboard();
    const n = book.create({ project: { host, path: absPath } });
    setTab('notes');
    if (narrow) return onOpenNote(n.id, { focus: true });
    setOpenNoteId(n.id);
    focusWhenThere('.space-notes-pane .note-text');
  };
  // New note, from the Space's menu: made here, then the menu's ask is done.
  useEffect(() => {
    if (tool !== 'note') return;
    onTool(null);
    createSpaceNote();
  });

  async function adoptAll(chief: Win) {
    let ok = 0;
    const failed: string[] = [];
    for (const w of unmanaged) {
      try {
        await client.setSupervision(w.uid, { role: 'worker', managedBy: chief.uid, muteAlerts: true });
        ok++;
      } catch (e) {
        failed.push(`${w.title}: ${errorText(e)}`);
      }
    }
    await refresh(host);
    if (failed.length) {
      toast(`Adopted ${ok} of ${unmanaged.length}; failed: ${failed[0]}`);
    } else if (ok > 0) {
      toast(`Assigned ${ok} session${ok === 1 ? '' : 's'} to ${chief.title}`);
    }
  }

  const openTaskCount = tasks.filter((t) => !taskClosed(t)).length;
  const tabs: Array<{ id: PortalTab; label: string; count?: number }> = [
    { id: 'overview', label: 'Sessions', count: windows.length },
    ...(absPath ? [{ id: 'notes' as const, label: 'Notes', count: spaceNotes.length }] : []),
  ];
  const close = () => onTool(null);

  return (
    <div className="space-portal">
      {tabs.length > 1 && (
        <div className="space-portal-bar">
        <div className="seg space-portal-tabs" role="tablist" aria-label={`${spaceName}: sessions or notes`}>
          <Glide match=".on" className="thumb" />
          {tabs.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
              <span>{t.label}</span>
              {t.count !== undefined && t.count > 0 && <span className="tab-count">{t.count}</span>}
            </button>
          ))}
        </div>
        {/* On Notes it has nothing to filter; the switch stays where it is. */}
        {tab === 'overview' && filter}
        </div>
      )}

      {tab === 'overview' && (
        <>
          {/* A Chief the Space has, over its sessions; with none, nothing (a Space needn't have one). */}
          {supportsSupervision && chiefs.length > 0 && (
            <section className="space-chief-strip" aria-label="Chief of Staff">
              <div className="space-chief-grid">
                {chiefs.map((c) => (
                  <SpaceChiefCard
                    key={c.key}
                    chief={c}
                    workers={workersOf(allWindows, c.uid, host)}
                    unmanagedCount={unmanaged.length}
                    client={client}
                    onOpen={onOpen}
                    onAdoptAll={() => void adoptAll(c)}
                  />
                ))}
              </div>
            </section>
          )}
          {children}
        </>
      )}

      {tab === 'notes' && absPath && (
        <Suspense fallback={<Loading />}>
          <SpaceNotesPane
            spaceName={spaceName}
            host={host}
            notes={spaceNotes}
            openId={openNoteId}
            setOpenId={setOpenNoteId}
            onCreate={createSpaceNote}
            state={state}
            client={client}
            narrow={narrow}
            chiefs={chiefs}
            canPromote={supportsSpaceContext}
            onOpenKey={onOpenKey}
            onOpenNote={onOpenNote}
            onNewSession={onNoteSession}
            sendToChief={(note, chief) => sendToChief(client, effectiveHostState.features, book, host, note, chief)}
          />
        </Suspense>
      )}

      {tool === 'files' && filesRoot && (
        <SpaceToolSheet title={`${spaceName} · Files`} onClose={close}>
        <SpaceFilesPane
          spaceName={spaceName}
          absPath={filesRoot}
          contextAbsPath={contextAbsPath ?? filesRoot}
          hasSpaceContext={supportsSpaceContext}
          client={client}
          chiefs={chiefs}
          chief={activeChief}
          chiefGone={heldChief && !activeChief ? heldChief.title : undefined}
          onSelectChief={(uid) => {
            const c = chiefs.find((x) => x.uid === uid);
            if (c) setChiefFor({ space: spaceKey, uid, title: c.title || c.name });
          }}
          onOpenChief={activeChief ? () => onOpen(activeChief) : undefined}
          media={(effectiveHostState.features?.media ?? 0) >= 1}
        />
        </SpaceToolSheet>
      )}

      {tool === 'tasks' && supportsFleet && (
        <SpaceToolSheet title={`${spaceName} · Tasks${openTaskCount ? ` (${openTaskCount} open)` : ''}`} onClose={close}>
        <SpaceTasksPane
          spaceName={spaceName}
          tasks={tasks}
          loaded={tasksLoaded}
          error={taskError}
          sessions={windows}
          client={client}
          undoes={canUndoDelete(effectiveHostState.features)}
          onChanged={loadTasks}
          onOpen={(w) => (close(), onOpen(w))}
        />
        </SpaceToolSheet>
      )}

      {tool === 'memory' && supportsSpaceContext && (
        <SpaceToolSheet title={`${spaceName} · Knowledge`} onClose={close}>
        <SpaceMemoryPane
          spaceName={spaceName}
          isPlain={plain}
          contextPath={space?.contextPath}
          client={client}
        />
        </SpaceToolSheet>
      )}

      {tool === 'chief' && (
        <StartChiefDialog
          spaceName={spaceName}
          spacePath={absPath}
          spaceKind={space?.kind ?? 'space'}
          host={host}
          state={effectiveHostState}
          client={client}
          existingSessions={windows}
          unmanaged={unmanaged}
          onClose={close}
          onStarted={async (id, uid) => {
            const still = fromHere?.();
            close();
            await waitForWindow(() => refresh(host), { id, uid });
            // Another page or Space by now: you stay there, and the Chief is on this one.
            if (shown.current === tabKey && still?.() !== false) onOpenKey(host === state.hostname ? uid : `${host}/${uid}`);
          }}
        />
      )}

      {tool === 'context' && <SpaceContextDialog spaceName={spaceName} client={client} onClose={close} />}
    </div>
  );
}

/** One of the Space's own things (Files, Tasks, Knowledge), from its menu: a sheet over its page. */
function SpaceToolSheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(dialog, onClose);
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog ref={dialog} className="dialog wide space-dialog space-tool-sheet" aria-label={title} {...dialogProps}>
      <SheetBar title={title} onClose={dismiss} />
      <div className="sheet-body space-tool-body">
        <h2 className="in-bar">{title}</h2>
        {children}
        <div className="actions desk-close">
          <button type="button" className="btn small" onClick={dismiss}>
            Done
          </button>
        </div>
      </div>
    </dialog>
  );
}

/** Chief of Staff command card: live status, clickable worker roster, Adopt on an older host, and quick directive input. */
function SpaceChiefCard({
  chief,
  workers,
  unmanagedCount,
  client,
  onOpen,
  onAdoptAll,
}: {
  chief: Win;
  workers: Win[];
  unmanagedCount: number;
  client: HostApi;
  onOpen: (w: Win) => void;
  onAdoptAll: () => void;
}) {
  const { color } = look(chief.agent);
  const [wakes, setWakes] = useState<Job[]>([]);
  const [togglingWake, setTogglingWake] = useState<string | null>(null);

  const loadWakes = useCallback(() => {
    const owner = `system:chief:${chief.uid}`;
    client
      .jobs()
      .then((res) =>
        setWakes(
          (res.jobs ?? []).filter(
            (j) => (j.createdBy === owner || (j.action.kind === 'send' && j.action.target === chief.uid)) && j.state !== 'cancelled' && j.state !== 'done',
          ),
        ),
      )
      .catch(() => {});
  }, [client, chief.uid]);

  useEffect(() => {
    loadWakes();
  }, [loadWakes]);

  async function toggleWake(j: Job) {
    setTogglingWake(j.id);
    try {
      await client.jobVerb(j.id, j.state === 'paused' ? 'resume' : 'pause');
      loadWakes();
    } catch (err) {
      toast(errorText(err));
    } finally {
      setTogglingWake(null);
    }
  }

  return (
    <div className="space-chief-card">
      <div className="space-chief-top">
        <button className="space-chief-main" onClick={() => onOpen(chief)}>
          <span className="chip sm" style={{ '--agent': color } as React.CSSProperties}>
            <AgentLogo id={chief.agent} size={14} />
          </span>
          <StatusDot w={chief} />
          <span className="space-chief-info">
            <span className="space-chief-name-row">
              <span className="name">{chief.title || chief.name}</span>
              <span className="space-chief-role">Chief</span>
            </span>
            <span className="sub">
              {/* Idle says nothing, and its own Space is the page it's on. */}
              {statusWord(chief) !== 'idle' && `${statusWord(chief)} · `}
              {workers.length === 1 ? '1 worker' : `${workers.length} workers`}
              {!chief.supervision?.space && ' · Fleet-wide'}
            </span>
          </span>
        </button>
        {unmanagedCount > 0 && (
          <button className="btn ghost small" onClick={onAdoptAll} title="Assign unmanaged sessions in this Space to this Chief">
            Adopt {unmanagedCount}
          </button>
        )}
      </div>
      {workers.length > 0 && (
        <div className="space-chief-workers" aria-label="Supervised workers">
          {workers.map((w) => (
            <button key={w.key} type="button" className="worker-chip" onClick={() => onOpen(w)} title={`Open worker ${w.title || w.name}`}>
              <StatusDot w={w} />
              <span>{w.title || w.name}</span>
              {w.space && w.space !== w.project && <span className="worker-chip-repo">{w.project}</span>}
            </button>
          ))}
        </div>
      )}
      {wakes.length > 0 && (
        <div className="space-chief-wakes" aria-label="Event wakes">
          {wakes.map((j) => {
            const paused = j.state === 'paused';
            const label = j.trigger.kind === 'session' ? `on ${j.trigger.on}` : j.name;
            return (
              <button
                key={j.id}
                type="button"
                className={`wake-pill ${paused ? 'paused' : ''}`}
                disabled={togglingWake === j.id}
                onClick={() => void toggleWake(j)}
                title={`${j.name} (${j.state}) — click to ${paused ? 'resume' : 'pause'}`}
              >
                {paused ? `Paused: wakes ${label}` : `Wakes ${label}`}
              </button>
            );
          })}
        </div>
      )}
      {/* The session's own box (the app's ChiefComposer): chips, long pastes, @ files, files, the mic, the draft kept. */}
      <div className="space-chief-quick">
        <ComposerBar client={client} target={chief.uid} agent={chief.agent} w={chief} chief onSent={(r) => toast(r.outcome === 'queued' ? `Queued for ${chief.title || chief.name}` : `Sent to ${chief.title || chief.name}`)} />
      </div>
    </div>
  );
}

/** Space-scoped Files & Artifacts browser rooted in the Space folder. */
function SpaceFilesPane({
  spaceName,
  absPath,
  contextAbsPath,
  hasSpaceContext,
  client,
  chiefs,
  chief,
  chiefGone,
  onSelectChief,
  onOpenChief,
  media,
}: {
  spaceName: string;
  absPath: string;
  contextAbsPath: string;
  hasSpaceContext: boolean;
  client: HostApi;
  chiefs: Win[];
  chief: Win | null;
  /** The Chief files went to, its session ended since: nothing goes until you choose. */
  chiefGone?: string;
  onSelectChief: (uid: string) => void;
  onOpenChief?: () => void;
  /** The host streams media: video and sound play in the preview. */
  media: boolean;
}) {
  const [rootPath, setRootPath] = useState(absPath);
  const [keyBump, setKeyBump] = useState(0);
  // A file read in place: Markdown as a document, pictures, video and sound (as the app's Quick Look).
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    setRootPath(absPath);
  }, [absPath]);

  async function jump(sub?: 'artifacts' | 'memory') {
    if (!sub) {
      setRootPath(absPath);
      setKeyBump((k) => k + 1);
      return;
    }
    // Use Space-owned context directory for artifacts/ & memory/ so repo Spaces never pollute git working trees.
    const base = contextAbsPath || absPath;
    const target = `${base}/${sub}`;
    await client.fs.mkdir(target).catch(() => {});
    setRootPath(target);
    setKeyBump((k) => k + 1);
  }

  /** A file or folder handed to the Chief (its path, relative to the Space when it's in it). */
  async function sendToChief(ref: string) {
    if (!chief) return;
    const clean = ref.trim();
    try {
      await client.send(chief.uid, `Please review ${clean}`, true);
      toast(`Sent ${clean} to ${chief.title}`);
      onOpenChief?.();
    } catch (e) {
      toast(errorText(e));
    }
  }
  const copyPath = async (path: string) => {
    await copyText(path).catch(() => {});
    toast(`Copied ${path}`);
  };
  const name = (path: string) => path.slice(path.lastIndexOf('/') + 1);
  const rel = (path: string) => (path.startsWith(`${absPath}/`) ? path.slice(absPath.length + 1) : path);

  return (
    <div className="space-pane space-files-pane">
      <div className="space-pane-head">
        <div className="space-quick-dirs">
          <button className={`btn ghost small ${rootPath === absPath ? 'on' : ''}`} onClick={() => void jump()}>
            {spaceName}/
          </button>
          <button className={`btn ghost small ${rootPath === `${contextAbsPath}/artifacts` ? 'on' : ''}`} onClick={() => void jump('artifacts')}>
            artifacts/
          </button>
          {hasSpaceContext && (
            <button className={`btn ghost small ${rootPath === `${contextAbsPath}/memory` ? 'on' : ''}`} onClick={() => void jump('memory')}>
              memory/
            </button>
          )}
        </div>
        <div className="space-files-target">
          {(chiefGone !== undefined ? chiefs.length > 0 : chiefs.length > 1 && chief) && (
            <select
              className="space-select"
              aria-label="The Chief files go to"
              value={chief?.uid ?? ''}
              aria-invalid={chiefGone !== undefined || undefined}
              onChange={(e) => onSelectChief(e.target.value)}
            >
              {chiefGone !== undefined && (
                <option value="" disabled>
                  {`${chiefGone} has ended: choose`}
                </option>
              )}
              {chiefs.map((c) => (
                <option key={c.uid} value={c.uid}>
                  {c.title || c.name}
                </option>
              ))}
            </select>
          )}
          {chief?.runsOn && <span className="hint">{`${chief.title} runs on ${chief.runsOn.name}, which doesn't have these files`}</span>}
        </div>
      </div>
      <Suspense fallback={null}>
      <FilesPanel
        key={`${rootPath}:${keyBump}`}
        fs={client.fs}
        start={rootPath}
        cwd={absPath}
        agent={chief?.agent ?? 'claude'}
        onInsert={(t) => (chief && !chief.runsOn ? void sendToChief(t) : void copyPath(t.trim()))}
        onOpenFile={setPreview}
        rowActions={(path, file) => [
          ...(chief && !chief.runsOn ? [{ label: `Send to ${chief.title}`, aria: `Send ${file} to ${chief.title}`, run: () => void sendToChief(rel(path)) }] : []),
          { label: 'Copy Path', aria: `Copy path of ${file}`, run: () => void copyPath(path) },
        ]}
      />
      {preview && <FilePreview fs={client.fs} path={preview} title={name(preview)} media={media} onClose={() => setPreview(null)} />}
      </Suspense>
    </div>
  );
}

/** Where a task stands: a word you can press, for the other states and Delete. */
function TaskState({ task, onStatus, onDelete }: { task: FleetTask; onStatus: (s: FleetTaskStatus) => void; onDelete: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const failed = doneButFailed(task);
  const now = failed ? 'Says done, check failed' : (TASK_STATUSES.find((s) => s.id === task.status)?.label ?? task.status);
  return (
    <>
      <button ref={button} type="button" className={`btn ghost small task-state${failed ? ' check-failed' : ''}`} aria-haspopup="menu" aria-expanded={open} aria-label={`${task.title}: ${now}`} onClick={() => setOpen(!open)}>
        {now}
        <Icon name="chevron-down" size={14} />
      </button>
      <AhMenu
        label={task.title}
        trigger={button}
        open={open}
        onOpenChange={setOpen}
        sheet={!!button.current?.closest('.narrow')}
        items={[
          { section: '', id: 'state', label: 'State', radio: true, items: TASK_STATUSES.map((s) => ({ id: s.id, label: s.label, checked: s.id === task.status, onAction: () => onStatus(s.id) })) },
          { separator: true, id: 'apart' },
          { id: 'delete', label: 'Delete', danger: true, onAction: onDelete },
        ]}
      />
    </>
  );
}

/** Space-scoped fleet task ledger. */
function SpaceTasksPane({
  spaceName,
  tasks,
  loaded,
  error,
  sessions,
  client,
  undoes,
  onChanged,
  onOpen,
}: {
  spaceName: string;
  tasks: FleetTask[];
  loaded: boolean;
  error?: string | null;
  sessions: Win[];
  client: HostApi;
  /** The Space's machine can put a deleted task back. */
  undoes: boolean;
  onChanged: () => void;
  onOpen: (w: Win) => void;
}) {
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState(2);
  const [assignedUid, setAssignedUid] = useState('');
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  // At rest it's one field: how urgent and whose come with something to say it about.
  const writing = !!title.trim();

  async function addTask(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    try {
      await client.createFleetTask({
        title: title.trim(),
        space: spaceName,
        priority,
        ...(assignedUid ? { assignedUid } : {}),
      });
      setTitle('');
      setPriority(2);
      setAssignedUid('');
      // The button pressed goes with the text; the next task starts where this one did.
      field.current?.focus();
      onChanged();
    } catch (err) {
      toast(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(t: FleetTask, status: FleetTaskStatus) {
    try {
      await client.updateFleetTask(t.id, { status });
      onChanged();
    } catch (err) {
      toast(errorText(err));
    }
  }

  async function remove(t: FleetTask) {
    try {
      await client.deleteFleetTask(t.id);
      onChanged();
      if (undoes) offerUndo('Task deleted', () => client.restoreFleetTask(t.id).then(onChanged));
    } catch (err) {
      toast(errorText(err));
    }
  }

  return (
    <div className="space-pane space-tasks-pane">
      {error && <ReadFailed what="Couldn't read the tasks." error={error} stale={tasks.length > 0} onRetry={onChanged} />}
      <form className="inline-form space-task-form" onSubmit={(e) => void addTask(e)}>
        <input
          ref={field}
          className="space-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          enterKeyHint="done"
          placeholder={`Add a task for ${spaceName}…`}
          aria-label="New task title"
          maxLength={200}
        />
        {writing && (
          <select
            className="space-select"
            value={priority}
            onChange={(e) => setPriority(Number(e.target.value))}
            aria-label="Task priority"
          >
            {PRIORITIES.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        )}
        {writing && sessions.length > 0 && (
          <select className="space-select" value={assignedUid} onChange={(e) => setAssignedUid(e.target.value)} aria-label="Assign to session">
            <option value="">Unassigned</option>
            {sessions.map((w) => (
              <option key={w.uid} value={w.uid}>
                {w.title || w.name}
              </option>
            ))}
          </select>
        )}
        {writing && (
          <button type="submit" className="btn small" disabled={busy}>
            Add task
          </button>
        )}
      </form>

      {!loaded ? (
        <Loading label="Loading tasks" />
      ) : error && !tasks.length ? null : tasks.length === 0 ? (
        <EmptyState icon="queue" title="No tasks yet" detail="What's to be done here. The Chief of Staff sees them, takes them on and ticks them off." />
      ) : (
        <ul className="space-task-list">
          {tasksInOrder(tasks).map((t) => {
            const assignee = t.assignedUid ? sessions.find((w) => w.uid === t.assignedUid) : null;
            return (
              <li key={t.id} className={`space-task-row${taskClosed(t) ? ' is-done' : ''}`}>
                <span className="space-task-info">
                  <span className="name" dir="auto" title={t.id}>
                    {t.title}
                  </span>
                  {t.description && <span className="space-task-desc">{t.description}</span>}
                  <span className="sub">
                    {t.priority < 2 && (
                      <>
                        <span className="space-prio">{PRIORITIES.find((p) => p.value === t.priority)?.label.replace(/^P\d\s*/, '')}</span>
                        {' · '}
                      </>
                    )}
                    {assignee ? (
                      <>
                        <button type="button" className="linkish" onClick={() => onOpen(assignee)}>
                          {assignee.title || assignee.name}
                        </button>
                      </>
                    ) : t.assignedUid ? (
                      'A session that has ended'
                    ) : (
                      'Unassigned'
                    )}
                    {t.lastVerify && ` · ${checkWords(t.lastVerify)}`}
                    {t.result && ` · ${t.result}`}
                  </span>
                </span>
                <TaskState task={t} onStatus={(s) => void setStatus(t, s)} onDelete={() => void remove(t)} />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Inline editable memory file inside SpaceMemoryPane. */
function SpaceMemoryEntry({
  file,
  onSave,
  onDelete,
}: {
  file: MemoryFile;
  onSave: (text: string) => Promise<void>;
  onDelete?: () => Promise<void>;
}) {
  const [text, setText] = useState(file.text);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => setText(file.text), [file.text]);
  const dirty = text !== file.text;

  return (
    <details className="space-memory">
      <summary>
        <span className="mono">{file.name}</span>
        <span className="sub">{file.text.split('\n').find((l) => l.trim())?.replace(/^#+\s*/, '') ?? 'Empty'}</span>
      </summary>
      <div className="space-memory-body">
        <div className="space-memory-bar">
          <div className="seg" role="radiogroup" aria-label={`${file.name} mode`}>
            <button type="button" role="radio" aria-checked={!editing} className={!editing ? 'on' : ''} onClick={() => setEditing(false)}>
              Preview
            </button>
            <button type="button" role="radio" aria-checked={editing} className={editing ? 'on' : ''} onClick={() => setEditing(true)}>
              Edit
            </button>
          </div>
          <div className="space-memory-bar-actions">
            {onDelete && (
              <button
                type="button"
                className="btn ghost small danger"
                disabled={busy}
                onClick={async () => {
                  if (!(await askConfirm({ title: `Delete ${file.name}?`, body: 'Agents in this Space stop reading it. It can’t be undone.', confirm: 'Delete', danger: true }))) return;
                  setBusy(true);
                  await onDelete().finally(() => setBusy(false));
                }}
              >
                Delete
              </button>
            )}
            {editing && (
              <button
                type="button"
                className="btn primary small"
                disabled={!dirty || busy}
                onClick={() => void (setBusy(true), onSave(text).finally(() => setBusy(false)))}
              >
                Save
              </button>
            )}
          </div>
        </div>
        {file.truncated && <p className="hint">Only the first 256 KB is shown; saving keeps only what's here.</p>}
        {editing ? (
          <textarea data-saved={file.text} className="space-note-textarea" value={text} onChange={(e) => setText(e.target.value)} aria-label={file.name} />
        ) : (
          <div className="space-note-preview md">
            <Markdown text={file.text || '*Empty*'} />
          </div>
        )}
      </div>
    </details>
  );
}

/** Inline Preferences (`AGENTS.md`) and editable Memory (`memory/*.md`) for every Space kind. */
function SpaceMemoryPane({
  spaceName,
  isPlain,
  contextPath,
  client,
}: {
  spaceName: string;
  isPlain: boolean;
  contextPath?: string | null;
  client: HostApi;
}) {
  const [prefs, setPrefs] = useState<{ text: string; saved: string; updatedAt: number } | null>(null);
  const [memory, setMemory] = useState<MemoryFile[] | null>(null);
  const [newFile, setNewFile] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const loadMemory = useCallback(() => {
    client
      .spaceMemory(spaceName)
      .then((m) => setMemory(m.files))
      .catch((e) => setError(errorText(e)));
  }, [client, spaceName]);

  useEffect(() => {
    setError(null);
    client
      .spacePreferences(spaceName)
      .then((p) => setPrefs({ text: p.text, saved: p.text, updatedAt: p.updatedAt }))
      .catch((e) => setError(errorText(e)));
    loadMemory();
  }, [client, spaceName, loadMemory]);

  async function savePrefs() {
    if (!prefs) return;
    setSaving(true);
    try {
      const p = await client.putSpacePreferences(spaceName, prefs.text, prefs.updatedAt || undefined);
      setPrefs({ text: p.text, saved: p.text, updatedAt: p.updatedAt });
      toast('Saved Space preferences');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  const cleanNew = newFile.trim().replace(/\.md$/i, '');

  return (
    <div className="space-pane space-memory-pane">
      {error && <p className="form-error" role="alert">{error}</p>}
      <section className="space-section">
        <h3>Preferences</h3>
        <p className="hint" title={contextPath ?? undefined}>
          Every agent here reads this first.{!isPlain && ' It stays out of your Git repository.'}
        </p>
        {prefs ? (
          <>
            <div className="field">
              <textarea data-saved={prefs.saved} className="mono" rows={9} value={prefs.text} onChange={(e) => setPrefs({ ...prefs, text: e.target.value })} aria-label="Space preferences" />
            </div>
            <div className="actions">
              <button className="btn primary small" disabled={saving || prefs.text === prefs.saved} onClick={() => void savePrefs()}>
                Save preferences
              </button>
            </div>
          </>
        ) : (
          <Loading />
        )}
      </section>
      <section className="space-section">
        <h3>Memory</h3>
        <p className="hint">What agents here keep for one another, from one conversation to the next.</p>
        {memory === null ? (
          <Loading />
        ) : memory.length === 0 ? (
          <p className="hint">No memory files yet.</p>
        ) : (
          memory.map((f) => (
            <SpaceMemoryEntry
              key={f.name}
              file={f}
              onSave={async (text) => {
                setError(null);
                try {
                  const got = await client.putSpaceMemory(spaceName, f.name, text, f.updatedAt || undefined);
                  setMemory((m) => m && m.map((x) => (x.name === f.name ? got : x)));
                  toast(`Saved ${f.name}`);
                } catch (e) {
                  setError(errorText(e));
                }
              }}
              onDelete={
                f.name === 'MEMORY.md'
                  ? undefined
                  : async () => {
                      setError(null);
                      try {
                        await client.deleteSpaceMemory(spaceName, f.name);
                        loadMemory();
                        toast(`Deleted ${f.name}`);
                      } catch (e) {
                        setError(errorText(e));
                      }
                    }
              }
            />
          ))
        )}
        <form
          className="inline-form space-new-memory-row"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!cleanNew) return;
            if (cleanNew.toUpperCase() === 'MEMORY') {
              setError('MEMORY.md is the memory index: edit it above instead of creating a new file named MEMORY.');
              return;
            }
            setError(null);
            try {
              await client.putSpaceMemory(spaceName, `${cleanNew}.md`, `# ${cleanNew}\n`);
              setNewFile('');
              loadMemory();
              toast(`Added ${cleanNew}.md`);
            } catch (err) {
              setError(errorText(err));
            }
          }}
        >
          <input
            className="space-input"
            value={newFile}
            onChange={(e) => setNewFile(e.target.value)}
            placeholder="New file, like decisions"
            aria-label="New memory file"
            maxLength={77}
            autoCapitalize="off"
            spellCheck={false}
          />
          <button type="submit" className="btn small" disabled={!cleanNew}>
            Add file
          </button>
        </form>
      </section>
    </div>
  );
}

const sentence = (e: unknown) => errorText(e).replace(/([^.!?…])$/, '$1.');

/**
 * A new Chief's brief, asked again under its id if the answer is lost. One that can't go waits in the Chief's
 * own box, on the host too, as New session's first message does; said where you are, with the brief to copy.
 */
async function sendBrief(client: HostApi, uid: string, brief: string, named: boolean) {
  const id = crypto.randomUUID();
  try {
    await client.send(uid, brief, true, named ? id : undefined).catch(async (e) => {
      if (e instanceof ApiError || !named || !(await sendAgain(client, uid, brief, id))) throw e;
    });
  } catch (e) {
    // The box takes it, open now or later: here and on the host, for another device or after a reload.
    if (!leaveDraft(client, uid, brief) && window.dispatchEvent(new CustomEvent('ah:unsent', { cancelable: true, detail: { uid, text: brief } }))) keepOther({ kind: 'draft', base: client.base, uid, text: brief });
    // Its answer lost each time, it may have it: sent from the box as well, it would have it twice.
    const maybe = mayHaveStarted(e);
    const next = maybe ? "If it isn't there already, send it from its message box." : 'The brief is in its message box, to send from there.';
    sayNotStarted(`${sentence(e)} ${next}`, brief, `The Chief of Staff ${maybe ? 'may have started' : 'started'} without its brief`);
  }
}

/** Modal to start a Chief of Staff inside a Space (defaults to Space-scoped, allows multiple). */
function StartChiefDialog({
  spaceName,
  spacePath,
  spaceKind,
  host,
  state,
  client,
  existingSessions,
  unmanaged,
  onClose,
  onStarted,
}: {
  spaceName: string;
  spacePath: string | null;
  spaceKind: SpaceView['kind'];
  host: string;
  /** Merged state (all hosts, for cross-host navigation & notes). */
  state: State;
  /** The selected Space's own host state (its features, presets, home, defaultSession, fleet revision). */
  hostState?: State;
  client: HostApi;
  existingSessions: Win[];
  unmanaged: Win[];
  onClose: () => void;
  onStarted: (id: string, uid: string) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(dialog, onClose);
  // The machines joined to this Space's ah (HSE-7), and the one the Chief runs on: '' is the ah itself.
  const machines = machinesOf(state, PICK_MACHINE);
  const hub = machines.find((m) => m.kind === 'local');
  const [machine, setMachine] = useState('');
  const on = machines.find((m) => m.id === machine && m.kind !== 'local');
  const listed = catalogOf(state, on).filter((p) => p.available && !p.hidden && p.command);
  // Of the most used here, once the machine has said what it can start: not another one as sessions come and go.
  const [picked, setPresetId] = useState('');
  const presets = useKeepChosen(listed, picked, machine);
  const presetId = presets.some((p) => p.id === picked) ? picked : (frontAgents(presets, state.windows.map((w) => w.agent), {}, 3)[0]?.id ?? '');
  if (presetId && presetId !== picked) setPresetId(presetId);
  const here = spacePath ?? state.home;
  // Its folder on another machine: the project's there, by the same rules as New session.
  const [there, setThere] = useState<{ machine: string; cwd: string; create: boolean } | null>(null);
  const presses = useRef(new Presses());
  useEffect(() => {
    if (!on || !hub) return;
    let live = true;
    void (async () => {
      const last = await lastPlace(client, here).catch((): LastPlace => ({ last: null, folders: {} }));
      const host = onMachine(client, on.id);
      const cwd = await folderOn(on.id, { machine: hub.id, cwd: here }, last.folders, host, on.roots ?? []);
      const dir = await host.dir(cwd).catch(() => null);
      if (live) setThere({ machine: on.id, cwd, create: dir?.state === 'new' });
    })();
    return () => {
      live = false;
    };
  }, [on?.id, client, here]);
  const place = machine ? (on && there?.machine === on.id ? there : null) : { cwd: here, create: false };
  const [label, setLabel] = useState(`Chief of Staff · ${spaceName}`);
  const [adopt, setAdopt] = useState(unmanaged.length > 0);
  const [scoped, setScoped] = useState(true);
  const [instructions, setInstructions] = useState('');
  /** As they stand, also while it's being started. */
  const instructionsNow = useRef('');
  instructionsNow.current = instructions;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => dialog.current?.showModal(), []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!presetId || !place) return;
    setBusy(true);
    setError(null);
    try {
      const asked = {
        preset: presetId,
        cwd: place.cwd,
        ...(place.create ? { create: true } : {}),
        // Another machine's tmux sessions are its own: the one it starts in by itself.
        session: on ? '' : state.defaultSession,
        label: label.trim() || `Chief of Staff · ${spaceName}`,
        resume: false,
        worktree: false,
        space: spaceName,
        supervision: {
          role: 'chief' as const,
          ...(scoped ? { space: spaceName } : {}),
        },
        ...(on ? { placement: { hostId: on.id } } : {}),
      };
      const created = await client.create(on ? { ...asked, requestId: presses.current.id(asked) } : asked).catch((err) => {
        presses.current.failed(err);
        throw err;
      });
      if (adopt && unmanaged.length > 0) {
        const results = await Promise.allSettled(
          unmanaged.map((w) => client.setSupervision(w.uid, { role: 'worker', managedBy: created.uid, muteAlerts: true })),
        );
        const failed = results.filter((r) => r.status === 'rejected').length;
        if (failed > 0) {
          toast(`Chief started, but ${failed} of ${unmanaged.length} sessions could not be adopted`);
        }
      }
      let brief: string;
      try {
        brief = (await client.spaceBrief(spaceName, instructions.trim() || undefined)).brief;
      } catch {
        brief = buildSpaceChiefBrief({
          spaceName,
          spacePath,
          spaceKind,
          sessions: existingSessions.map((w) => ({ uid: w.uid, title: w.title || w.name, agent: w.agent, status: w.status })),
          customInstructions: instructions,
        });
      }
      await sendBrief(client, created.uid, brief, (state.features?.sendId ?? 0) > 0);
      // Closed since: it has started, and you've gone on.
      if (dialog.current) await onStarted(created.id, created.uid);
    } catch (err) {
      // Closed since: said where you are, with what was typed here only.
      if (!dialog.current) {
        const so = mayHaveStarted(err) ? ' It may have started: look for it in the list first.' : '';
        return sayNotStarted(`${sentence(err)}${so}`, instructionsNow.current.trim(), "Couldn't start the Chief of Staff");
      }
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} className="dialog new-session space-dialog" {...dialogProps}>
      <SheetBar onClose={dismiss} />
      <form onSubmit={(e) => void submit(e)}>
        <header className="ns-head">
          <h2>Start Chief of Staff</h2>
        </header>
        <p className="hint">
          An agent that runs {spaceName} for you: it starts sessions, hands out the tasks, follows the work and tells you what needs you.
        </p>

        {(machines.length > 0 || machine) && (
          <label className="field">
            <span>Machine</span>
            <MachineSelect machines={machines} value={machine} onChange={setMachine} starting />
            {machine && (
              <span className="hint" role="status">
                {!on ? MACHINE_GONE : cantStart(on) === 'Draining' ? `${on.name} takes no new sessions now.` : !on.online ? `${on.name} is unavailable.` : !place ? `Asking ${on.name}…` : place.create ? `Creates ${place.cwd} there.` : `Runs in ${place.cwd} there.`}
              </span>
            )}
          </label>
        )}

        <label className="field">
          <span>Agent</span>
          <select value={presetId} onChange={(e) => setPresetId(e.target.value)} required>
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>Name</span>
          <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} required />
        </label>

        <label className="check">
          <input type="checkbox" checked={scoped} onChange={(e) => setScoped(e.target.checked)} />
          <span>Only {spaceName}. Off, it may direct sessions everywhere.</span>
        </label>

        {unmanaged.length > 0 && (
          <label className="check">
            <input type="checkbox" checked={adopt} onChange={(e) => setAdopt(e.target.checked)} />
            <span>
              Supervise {unmanaged.length === 1 ? 'the existing session' : `the ${unmanaged.length} existing sessions`} here too: only what needs you still reaches you.
            </span>
          </label>
        )}

        <label className="field">
          <span>What it should do (optional)</span>
          <textarea
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            rows={4}
            placeholder="Get the auth refactor done. Check the tests before you call a task finished, and tell me what's blocked."
          />
        </label>

        {error && <p className="form-error" role="alert">{error}</p>}

        <div className="actions">
          <button type="button" className="btn ghost" onClick={dismiss}>
            Cancel
          </button>
          <ConfirmButton type="submit" className="btn primary" disabled={busy || !presetId || !place || !!(on && cantStart(on))}>
            {busy ? 'Starting…' : 'Start Chief of Staff'}
          </ConfirmButton>
        </div>
      </form>
    </dialog>
  );
}

/** Modal displaying the live Space context bundle injected into harnesses (`GET /api/spaces/:name/context`). */
function SpaceContextDialog({ spaceName, client, onClose }: { spaceName: string; client: HostApi; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(dialog, onClose);
  const [ctx, setCtx] = useState<SpaceContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    client
      .spaceContext(spaceName)
      .then((c) => setCtx(c))
      .catch((e) => setError(errorText(e)))
      .finally(() => setLoading(false));
  }, [client, spaceName]);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => dialog.current?.showModal(), []);

  return (
    <dialog ref={dialog} className="dialog wide space-dialog space-tool-sheet" aria-label={`${spaceName} · Context`} {...dialogProps}>
      <SheetBar title={`${spaceName} · Context`} onClose={dismiss} />
      <div className="sheet-body space-tool-body">
        <h2 className="in-bar">{spaceName} · Context</h2>
        <p className="hint" title={ctx?.contextFile}>
          What every agent started here is given
          {ctx && `: ${['its preferences', ...[[ctx.memoryFiles.length, 'memory file'] as const, [ctx.artifacts.length, 'artifact'] as const, [ctx.notes.length, 'note'] as const].filter(([n]) => n > 0).map(([n, what]) => `${n} ${what}${n === 1 ? '' : 's'}`)].join(', ')}`}.
        </p>
        {error && <p className="form-error" role="alert">{error}</p>}
        {loading && !ctx ? (
          <Loading label="Loading what agents are given" />
        ) : ctx ? (
          <>
            <pre className="space-context-pre mono">{ctx.markdown}</pre>
          </>
        ) : null}
        <div className="actions">
          <button type="button" className="btn ghost small" onClick={load} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
          {ctx && (
            <CopyButton text={ctx.markdown} word="Copy Markdown" className="btn ghost small" />
          )}
          <button type="button" className="btn small desk-close" onClick={dismiss}>
            Done
          </button>
        </div>
      </div>
    </dialog>
  );
}
