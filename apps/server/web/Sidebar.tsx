import { useNotes } from './useNotes.ts';
import { Fragment, memo, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { contextMenu } from './contextMenu.ts';
import { SESSION_THERE, machineNote, movesMachine } from './machines.ts';
import { SessionActionsContext } from './PressMenu.tsx';
import type { State, Win } from './api.ts';
import { askConfirm } from './ask.tsx';
import { AhMark, Icon } from './icons.tsx';
import { ScmMark } from './scm.tsx';
import { Reveal } from './Handoff.tsx';
import { look } from './agents.ts';
import { AgentLogo, shortModel } from './logos.tsx';
import { setGroupList, toggleFolded, useFoldedGroups, useSavedGroups, useSessionOrder, useSessionSort } from './groupOrder.ts';
import { movedSessionOrders, RECENT_SECTION, saveGroupMove, sidebarSections } from './sessionOrder.ts';
import { commandLabel, isMac, runCommand, runCommandSoon, type CommandId } from './shortcuts.ts';
import { ShortcutHint, shortcutTitle, useShortcutRevision } from './shortcuts.tsx';
import { Glide } from './Glide.tsx';
import { useFlip } from './useFlip.ts';
import { AhMenu, type MenuEntry } from './AhMenu.tsx';
import { copySessionLink } from './selection.ts';
import { canShare, shareLink } from './share.ts';
import { elsewhere, opensElsewhere, sessionLink } from './sessionKeys.ts';
import { unseen } from './status.ts';
import { StatusDot, StatusPill, QueueCount } from './states.tsx';
import { workingSince } from './activity.ts';
import { WorkingTime } from './WorkingTime.tsx';
import { snippet } from './sessionLine.tsx';

export type Page = 'inbox' | 'settings' | 'review' | 'notes' | 'jobs' | 'usage';

type Props = {
  /** Workspaces 1–9: where you are, and which hold something. */
  workspaces?: { current: number; used: number[] };
  onWorkspace?: (n: number) => void;
  state: State | null;
  error: string | null;
  page: Page;
  selected: string | null;
  /** Every session key currently on screen: one in single view, all panes in split view. */
  visibleKeys: string[];
  device: string;
  onPage: (p: Page) => void;
  onSelect: (key: string) => void;
  onSearch: () => void;
  /** Open the new-session dialog. A Space passes its directory, host, and Space Chief context. */
  onNew: (where?: { cwd: string; host: string; spaceContext?: { name: string; host: string; chiefs: Win[] } }) => void;
  /** Open a Space's Portal directly from its sidebar header. */
  onOpenSpace?: (name: string, host: string) => void;
  /** Make a Space (docs/spec/17-spaces.md), from this project when one is named. */
  onNewSpace: (from?: { project: string; host: string }) => void;
  /** The Spaces made on this host, the empty ones too. */
  made: string[];
  onWorktrees: () => void;
  /** Persist a sparse order key (F43). */
  onReorder: (uid: string, host: string, order: number) => void;
  /** Terminate the live session (F44). */
  onKill: (w: Win) => void;
  /** Fork the live session into a fresh worktree (F36). */
  onFork?: (w: Win) => void;
  /** Start dragging a session toward a split pane (F46). */
  onDragSession?: (w: Win) => void;
  /** Collapse the sidebar into a rail. */
  onCollapse: () => void;
  /** Continue a session from another device (Handoff), when there is one. */
  handoff?: React.ReactNode;
};

/** Terminate means killing the tmux window, not forgetting history (F44). */
export function confirmTerminate(w: Win) {
  const hot = w.status === 'busy' || w.status === 'waiting' || w.queued > 0;
  const why = w.status === 'waiting' ? 'is waiting for your input' : w.status === 'busy' ? 'is currently working' : `has ${w.queued} queued message${w.queued === 1 ? '' : 's'}`;
  return askConfirm({
    title: `Terminate "${w.title}"?`,
    // Say what survives: an agent's conversation can be picked up again; a shell's processes can't.
    body: (w.agent
      ? `${hot ? `It ${why}, and will be stopped.` : 'The agent will be stopped.'} Its conversation stays in History, and Resume picks it up again.`
      : `${hot ? `It ${why}. ` : ''}The shell and anything running in it will be stopped.`) + (w.terminal ? ' Its attached terminal and anything running in it will also stop.' : ''),
    confirm: 'Terminate',
    danger: true,
  });
}

/** Desktop navigation: inbox, hosts, and every live session grouped by host (or project). */
/** A shell's folder inside its project ("web/gui"), or "" at the project root. */
const lastFolder = (path: string) => (path.includes('/') ? `…/${path.replace(/\/+$/, '').split('/').pop()}` : path);

function subdir(w: Win): string {
  if (w.cwd === w.projectPath) return '';
  return w.cwd.startsWith(`${w.projectPath}/`) ? w.cwd.slice(w.projectPath.length + 1) : w.cwd;
}

export function Sidebar({ workspaces, onWorkspace, state, error, page, selected, visibleKeys, device, onPage, onSelect, onSearch, onNew, onOpenSpace, onNewSpace, made, onWorktrees, onReorder, onKill, onFork, onDragSession, onCollapse, handoff }: Props) {
  useShortcutRevision();
  const windows = state?.windows ?? [];
  const visible = new Set(visibleKeys);
  const waiting = windows.filter((w) => w.status === 'waiting').length;
  // This browser's notes (web/notes.ts): the count follows what's on the device.
  const notes = useNotes().list().length;
  const multiHost = (state?.hosts.length ?? 0) > 1;
  const savedGroups = useSavedGroups(multiHost);
  const [drag, setDrag] = useState<{ kind: 'session'; key: string } | { kind: 'group'; id: string } | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);
  const [overAfter, setOverAfter] = useState(false);
  const [overGroup, setOverGroup] = useState<string | null>(null);
  const [menuKey, setMenuKey] = useState<string | null>(null);

  const sort = useSessionSort();
  const order = useSessionOrder();
  /** Rows are dragged into place only where the order is yours to set: not by the latest message, not in the one list. */
  const arranging = order === 'manual' && sort !== 'recent';
  const folded = useFoldedGroups();
  const sections = sidebarSections(windows, multiHost, savedGroups, sort, made, order);
  const firstProject = sections.find((s) => s.kind === 'project')?.id;
  const flip = useFlip<HTMLDivElement>(sections.map((s) => `${s.id}:${s.windows.map((w) => w.key).join(',')}`).join('|'));

  function dropSession(group: Win[], target: Win, after: boolean) {
    if (drag?.kind !== 'session' || !arranging) return;
    // Cross-group drags never mutate project/host metadata (F43 v1): ignore them.
    if (!group.some((w) => w.key === drag.key) || drag.key === target.key) return;
    for (const change of movedSessionOrders(group, drag.key, target.key, after)) {
      const row = group.find((w) => w.key === change.key);
      if (row) onReorder(row.uid, row.host, change.order);
    }
  }

  // Each session's status as last drawn, so a dot can tell a change from a first draw.
  const shown = useRef(new Map<string, string>());
  // The status each dot last popped for: kept while it lasts, so a re-render can't cut the pop short.
  const popped = useRef(new Map<string, string>());
  useEffect(() => {
    for (const w of state?.windows ?? []) shown.current.set(w.key, w.status);
  });

  /** Keyboard reorder (Alt+Shift+↑/↓ on a focused row): one place up or down within its group. */
  function nudgeSession(group: Win[], w: Win, dir: -1 | 1) {
    if (!arranging) return;
    const at = group.findIndex((x) => x.key === w.key);
    const target = group[at + dir];
    if (!target) return;
    for (const change of movedSessionOrders(group, w.key, target.key, dir > 0)) {
      const row = group.find((x) => x.key === change.key);
      if (row) onReorder(row.uid, row.host, change.order);
    }
  }

  function dropGroup(targetId: string, after: boolean) {
    if (drag?.kind !== 'group' || drag.id === targetId) return;
    setGroupList(multiHost ? 'host' : 'project', saveGroupMove(sections.map((section) => section.id), savedGroups, drag.id, targetId, after));
  }

  // The rows are memoized (SideRow): a state patch draws the row it changed, not every row.
  // What they do reaches the latest state and props through here.
  const actions = useContext(SessionActionsContext);
  const onMove = actions?.move;
  const latest = useRef({ arranging, drag, sections, onSelect, onKill, onFork, onMove, onDragSession, dropSession, nudgeSession });
  latest.current = { arranging, drag, sections, onSelect, onKill, onFork, onMove, onDragSession, dropSession, nudgeSession };
  const rowApi = useMemo<SideRowApi>(() => {
    const groupOf = (w: Win) => latest.current.sections.find((s) => s.windows.some((x) => x.key === w.key))?.windows ?? [];
    return {
      setMenuKey,
      select: (key) => latest.current.onSelect(key),
      kill: (w) => latest.current.onKill(w),
      fork: (w) => latest.current.onFork?.(w),
      move: (w) => latest.current.onMove?.(w),
      dragStart: (w) => {
        setMenuKey(null);
        setDrag({ kind: 'session', key: w.key });
        latest.current.onDragSession?.(w);
      },
      dragEnd: () => {
        setDrag(null);
        setOverKey(null);
        setOverGroup(null);
      },
      groupDrag: () => latest.current.drag?.kind === 'group',
      dragOver: (w, after) => {
        const d = latest.current.drag;
        if (d?.kind !== 'session' || d.key === w.key || !latest.current.arranging) return false;
        setOverKey(w.key);
        setOverAfter(after);
        return true;
      },
      dragLeave: (w) => setOverKey((k) => (k === w.key ? null : k)),
      drop: (w, after) => {
        setOverKey(null);
        latest.current.dropSession(groupOf(w), w, after);
      },
      nudge: (w, dir) => latest.current.nudgeSession(groupOf(w), w, dir),
    };
  }, []);

  function row(w: Win) {
    // The dot pops when the status changes, not every time the sidebar draws it.
    if (shown.current.has(w.key) && shown.current.get(w.key) !== w.status) popped.current.set(w.key, w.status);
    const over = overKey === w.key ? (overAfter ? 'drop-after' : 'drop') : '';
    return <SideRow key={w.key} w={w} menu={menuKey === w.key} over={over} dragging={drag?.kind === 'session' && drag.key === w.key} active={w.key === selected} seen={visible.has(w.key)} pop={popped.current.get(w.key) === w.status} canFork={!!onFork} there={!!actions?.works(w, SESSION_THERE)} canMove={w.host === state?.hostname && movesMachine(state, w.agent)} api={rowApi} spaceName={sort === 'recent' ? w.space || w.project : undefined} />;
  }

  return (
    <nav
      className={`sidebar${arranging ? '' : ' no-arrange'}`}
      data-rove="button.nav-item, a.side-session"
      onKeyDown={(e) => {
        // Escape hands the keyboard back to the open session. Slid over the page, it puts the
        // sidebar away instead (useSideSwipe), and focus goes back with it (App).
        if (e.key === 'Escape' && (e.target as HTMLElement).closest('.side-session, .nav-item') && !(e.target as HTMLElement).closest('.side-over')) {
          e.preventDefault();
          runCommand('focus-main');
        }
      }}
    >
      <div className="brand">
        <span className="logo"><AhMark /></span>
        <span className="brand-name">ah</span>
        {/* The machine ah runs on, and whether this device is connected to it right now. */}
        <span className="host-pill" title={error ? `Can't reach ${state?.hostname ?? 'the host'}: ${error}` : `Connected to ${state?.hostname ?? 'the host'} from this ${device}`}>
          <span key={error ? 'off' : 'on'} className={`dot ${error ? 'offline' : 'online'}`} /> {state?.hostname ?? device}
        </span>
        <button className="icon-btn small" onClick={onCollapse} title={shortcutTitle('Hide sidebar', 'toggle-sidebar')} aria-label="Hide sidebar">
          <Icon name="panel-hide" />
        </button>
      </div>

      {/* Like Omarchy's bar: shown once a second workspace is in use. */}
      {workspaces && (workspaces.current !== 1 || workspaces.used.some((n) => n !== workspaces.current)) && (
        <div className="ws-dots" role="group" aria-label="Workspaces">
          <Glide match=".on" className="ws-glide" />
          {[1, 2, 3, 4, 5, 6, 7, 8, 9]
            .filter((n) => n === workspaces.current || workspaces.used.includes(n))
            .map((n) => (
              <button
                key={n}
                className={n === workspaces.current ? 'on' : ''}
                aria-current={n === workspaces.current ? true : undefined}
                title={shortcutTitle(`Workspace ${n}`, `workspace-${n}` as CommandId)}
                onClick={() => onWorkspace?.(n)}
              >
                {n}
              </button>
            ))}
        </div>
      )}

      {/* Off a Mac the chord is three worded caps: they show when the field is reached for, so the label keeps its room. */}
      <button className="search" data-wordy={!isMac() || undefined} title={shortcutTitle(commandLabel('switcher'), 'switcher')} onClick={onSearch}>
        <Icon name="search" size={15} />
        <span>{commandLabel('switcher')}</span>
        <ShortcutHint id="switcher" />
      </button>

      <Reveal>{handoff}</Reveal>

      <div className="side-nav">
      <Glide match=".nav-item.on" className="side-glide" />
      <button className={`nav-item ${page === 'inbox' && !selected ? 'on' : ''}`} title={shortcutTitle('Inbox', 'go-inbox')} onClick={() => onPage('inbox')}>
        <Icon name="inbox" />
        <span className="grow">Inbox</span>
        {/* No count at nothing, as a Mac sidebar's: an empty list says "0" by being empty. */}
        {waiting > 0 ? <span className="badge">{waiting}</span> : windows.length > 0 && <span className="count">{windows.length}</span>}
      </button>
      <button className={`nav-item ${page === 'review' && !selected ? 'on' : ''}`} title={shortcutTitle('Review', 'go-review')} onClick={() => onPage('review')}>
        <Icon name="stack" />
        <span className="grow">Review</span>
        {(state?.review?.alerts.length ?? 0) > 0 && <span className="badge">{state!.review!.alerts.length}</span>}
      </button>
      {(state?.features?.notes ?? 0) > 0 && (
        <button className={`nav-item ${page === 'notes' && !selected ? 'on' : ''}`} title={shortcutTitle('Notes', 'go-notes')} onClick={() => onPage('notes')}>
          <Icon name="note" />
          <span className="grow">Notes</span>
          {notes > 0 && <span className="count">{notes}</span>}
        </button>
      )}
      {(state?.features?.jobs ?? 0) > 0 && (
        <button className={`nav-item ${page === 'jobs' && !selected ? 'on' : ''}`} title={shortcutTitle('Jobs', 'go-jobs')} onClick={() => onPage('jobs')}>
          <Icon name="queue" />
          <span className="grow">Jobs</span>
          {(state?.jobs?.waiting.length ?? 0) > 0 ? <span className="badge">{state!.jobs!.waiting.length}</span> : (state?.jobs?.running.length ?? 0) > 0 && <span className="count">{state!.jobs!.running.length}</span>}
        </button>
      )}
      {(state?.features?.usage ?? 0) > 0 && (
        <button className={`nav-item ${page === 'usage' && !selected ? 'on' : ''}`} title={shortcutTitle('Usage', 'go-usage')} onClick={() => onPage('usage')}>
          <Icon name="effort" />
          <span className="grow">Usage</span>
        </button>
      )}

      <button className={`nav-item ${page === 'settings' && !selected ? 'on' : ''}`} title={shortcutTitle('Settings', 'go-settings')} onClick={() => onPage('settings')}>
        <Icon name="gear" />
        <span className="grow">Settings</span>
      </button>
      </div>

      <div className="side-scroll" ref={flip}>
        <Glide match=".side-session.on" className="side-glide accent" />
        {multiHost && (
          <>
            <div className="side-label">
              <span className="grow">Hosts</span>
            </div>
            {state!.hosts.map((h) => (
              <div key={h.name} className="nav-item" style={{ cursor: 'default' }}>
                <span className={`dot ${h.online ? 'online' : 'offline'}`} />
                <span className="grow mono">{h.name}</span>
                <span className="count">{h.online ? windows.filter((w) => w.host === h.name).length : 'offline'}</span>
              </div>
            ))}
          </>
        )}
        <div className="side-label projects-label">
          <span className="grow">{sort === 'recent' ? 'All sessions' : multiHost ? 'Sessions' : 'Spaces'}</span>
          <button type="button" className="label-add" title={shortcutTitle('New Space', 'new-project')} aria-label="New Space" onClick={() => onNewSpace()}>
            <Icon name="plus" size={12} />
          </button>
        </div>
        {/* None yet is said: what's below is projects, which are no Spaces. */}
        {sort !== 'recent' && !multiHost && !sections.some((s) => s.kind === 'space') && <p className="side-none">None yet</p>}
        {sections.map((section) => {
          const group = section.id;
          const ws = section.windows;
          // The latest-active list (Sort sessions → Recent activity) is one block with no header.
          if (group === RECENT_SECTION) return <section key="recent" className="side-block">{ws.map((w) => row(w))}</section>;
          const shut = folded.has(group);
          const waiting = ws.filter((w) => w.status === 'waiting').length;
          const dragging = drag?.kind === 'group' && drag.id === group;
          const over = overGroup === group && !dragging;
          return (
            <Fragment key={group}>
            {group === firstProject && (
              <div className="side-label projects-label">
                <span className="grow" title="Folders your sessions run in. Make one a Space to share preferences and memory between its sessions.">Projects</span>
              </div>
            )}
            <section
              className={`side-block${dragging ? ' dragging' : ''}${over ? (overAfter ? ' drop-after' : ' drop') : ''}`}
              onDragOver={(e) => {
                if (drag?.kind !== 'group' || drag.id === group) return;
                e.preventDefault();
                setOverGroup(group);
                setOverAfter(lowerHalf(e));
              }}
              onDrop={(e) => {
                if (drag?.kind !== 'group') return;
                e.preventDefault();
                setOverGroup(null);
                dropGroup(group, lowerHalf(e));
              }}
            >
              <div
                className={`side-label ${multiHost ? 'host' : ''}`}
                data-flip={`g:${group}`}
                draggable
                onDragStart={(e) => {
                  setDrag({ kind: 'group', id: group });
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/ah-group', group);
                }}
                onDragEnd={() => {
                  setDrag(null);
                  setOverGroup(null);
                }}
              >
                <span className="grip" title="Drag to reorder" aria-hidden>
                  ⠿
                </span>
                {/* Folds the block to its header, as the app's (and Finder's) sidebar groups fold. */}
                <button
                  type="button"
                  className={`side-fold${shut ? ' shut' : ''}`}
                  aria-label={`Fold ${section.name}`}
                  aria-expanded={!shut}
                  title={shut ? `Show ${section.name}'s sessions` : `Fold ${section.name}`}
                  draggable={false}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={() => toggleFolded(group)}
                >
                  <Icon name="chevron-down" size={12} />
                </button>
                {multiHost && <span className="dot online" />}
                {onOpenSpace && section.kind === 'space' ? (
                  <button
                    type="button"
                    className="side-space-btn"
                    title={`Open the Space ${section.name}`}
                    draggable={false}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={() => onOpenSpace(section.name, ws[0]?.host ?? state?.hostname ?? '')}
                  >
                    {section.name}
                  </button>
                ) : (
                  <span className="grow" title={section.name}>{section.name}</span>
                )}
                {section.kind === 'project' && (
                  <button
                    type="button"
                    className="label-add"
                    title={`Make ${section.name} a Space: its sessions share preferences and memory`}
                    aria-label={`Make ${section.name} a Space`}
                    draggable={false}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={() => onNewSpace({ project: ws[0].projectPath, host: ws[0].host })}
                  >
                    <Icon name="folder-plus" size={13} />
                  </button>
                )}
                {!multiHost && (
                  <button
                    type="button"
                    className="label-add"
                    title={`New session in ${section.name}`}
                    aria-label={`New session in ${section.name}`}
                    draggable={false}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={() => {
                      const home = ws.find((w) => !w.worktree) ?? ws[0];
                      const host = home?.host ?? state?.hostname ?? '';
                      const chiefs = windows.filter((w) => w.host === host && w.supervision?.role === 'chief' && (w.supervision.space ?? w.space) === section.name);
                      // A Space with nothing in it yet: New session finds its folder by its name.
                      onNew({ cwd: home?.projectPath ?? '~', host, ...(section.kind === 'space' ? { spaceContext: { name: section.name, host, chiefs } } : {}) });
                    }}
                  >
                    <Icon name="plus" size={12} />
                  </button>
                )}
                {shut && (
                  <span className={`side-count${waiting ? ' waiting' : ''}`} aria-label={`${ws.length} sessions${waiting ? `, ${waiting} need you` : ''}`}>
                    {ws.length}
                  </span>
                )}
              </div>
              {!shut && ws.map((w) => row(w))}
            </section>
            </Fragment>
          );
        })}
      </div>

      <footer className="side-foot">
        <button className="btn block" onClick={() => onNew()} title={shortcutTitle('New session', 'new-session')}>
          <span>New session</span>
          <ShortcutHint id="new-session" />
        </button>
        <div className="row-btns">
          <button className="btn ghost small" onClick={onWorktrees}>
            <Icon name="branch" size={14} /> Worktrees
          </button>
        </div>
      </footer>
    </nav>
  );
}

type SideRowApi = {
  setMenuKey: (key: string | null) => void;
  select: (key: string) => void;
  kill: (w: Win) => void;
  fork: (w: Win) => void;
  move: (w: Win) => void;
  dragStart: (w: Win) => void;
  dragEnd: () => void;
  /** A Space's block is being dragged: rows let it through. */
  groupDrag: () => boolean;
  /** A session dragged over this row: true when it may drop here. */
  dragOver: (w: Win, after: boolean) => boolean;
  dragLeave: (w: Win) => void;
  drop: (w: Win, after: boolean) => void;
  nudge: (w: Win, dir: -1 | 1) => void;
};

function lowerHalf(e: React.DragEvent<HTMLElement>) {
  const box = e.currentTarget.getBoundingClientRect();
  return e.clientY >= box.top + box.height / 2;
}

type SideRowProps = { /** The Space (or project) it's in, when the list doesn't group by it. */ spaceName?: string; w: Win; menu: boolean; over: string; dragging: boolean; active: boolean; seen: boolean; pop: boolean; canFork: boolean; /** What its ah does for a session here, it does for this one. */ there: boolean; canMove: boolean; api: SideRowApi };

/** A session in the sidebar: drawn again when it, or how it's shown (open, its menu, a drag over it), changed. */
const SideRow = memo(function SideRow({ w, menu, over, dragging, active, seen, pop, canFork, there, canMove, api, spaceName }: SideRowProps) {
  // On screen (the focused pane or another): its box is in view, so its draft isn't news here.
  const said = snippet(w, active || seen);
  // On a machine joined to this one: which, and whether it's there.
  const machine = machineNote(w, false);
  const { color } = look(w.agent);
  const modelLabel = shortModel(w.model);
  // Its ··· menu, from a secondary click or a finger held on the row too.
  const press = contextMenu(() => api.setMenuKey(w.key));
  const more = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLAnchorElement>(null);
  // The session menu's own rows and words: opening the session, then the command, as its ··· would.
  const go = (fn: () => void) => () => {
    api.setMenuKey(null);
    fn();
  };
  const away = menu ? elsewhere() : null;
  const items: MenuEntry[] = menu
    ? [
        { id: 'open', label: 'Open', onAction: go(() => api.select(w.key)) },
        ...([...(there ? (['panel-terminal'] as const) : []), 'rename', 'pin', ...(w.agent ? (['send-to'] as const) : [])] as const).map((id) => ({
          id,
          label: id === 'pin' && w.pinned ? 'Unpin' : commandLabel(id),
          onAction: go(() => {
            api.select(w.key);
            runCommandSoon(id);
          }),
        })),
        ...(away ? [{ id: 'elsewhere', label: away.label, onAction: go(() => away.open(w.key)) }] : []),
        // To paste into another session's box.
        { id: 'copy-link', label: 'Copy Link', onAction: go(() => copySessionLink(w.key)) },
        ...(canShare ? [{ id: 'share', label: 'Share…', onAction: go(() => shareLink(sessionLink(w.key, location.origin), w.title)) }] : []),
        ...(canFork && there && w.agent ? [{ id: 'fork', label: commandLabel('fork'), onAction: go(() => api.fork(w)) }] : []),
        ...(canMove ? [{ id: 'move', label: commandLabel('move-machine'), onAction: go(() => api.move(w)) }] : []),
        {
          id: 'terminate',
          label: commandLabel('terminate'),
          danger: true,
          onAction: go(() =>
            void confirmTerminate(w).then((ok) => {
              if (ok) api.kill(w);
            }),
          ),
        },
      ]
    : [];
  const since = workingSince(w);
  return (
    <div
      data-flip={w.key}
      className={`side-row ${over} ${dragging ? 'dragging' : ''}`}
      {...press}
      draggable
      onDragStart={(e) => {
        press.onDragStart();
        api.dragStart(w);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/ah-session', w.key);
      }}
      onDragEnd={api.dragEnd}
      onDragOver={(e) => {
        if (api.groupDrag()) return;
        if (api.dragOver(w, lowerHalf(e))) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onDragLeave={() => api.dragLeave(w)}
      onDrop={(e) => {
        if (api.groupDrag()) return;
        e.preventDefault();
        e.stopPropagation();
        api.drop(w, lowerHalf(e));
      }}
    >
      {/* A link to the session: a click opens it here, ⌘/Ctrl or a middle click in a new tab (NAV-11). */}
      <a
        ref={row}
        href={sessionLink(w.key, location.origin)}
        onAuxClick={(e) => void opensElsewhere(e)}
        draggable={false}
        className={`side-session ${w.agent ? '' : 'shellish'}${active ? ' on' : ''}${seen && !active ? ' visible' : ''}${unseen(w) ? ' unseen' : ''}`}
        style={{ '--agent': color } as React.CSSProperties}
        onClick={(e) => {
          if (opensElsewhere(e)) return;
          e.preventDefault();
          api.select(w.key);
        }}
        onKeyDown={(e) => {
          if (!e.altKey || !e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
          e.preventDefault();
          api.nudge(w, e.key === 'ArrowUp' ? -1 : 1);
        }} aria-current={active ? true : undefined} title={`${w.title} — ${w.cwd}${modelLabel ? ` — ${modelLabel}` : ''}${w.launch ? ` — ${w.launch}` : ''}`}>
        <span className="grip" aria-hidden>
          ⠿
        </span>
        <span className="chip sm">
          <AgentLogo id={w.agent} size={13} />
        </span>

        <span className="side-text">
          <span className="name">
            {w.pinned ? '★ ' : ''}
            <bdi>{w.agent ? w.title : w.title === 'shell' ? w.command : w.title}</bdi>
          </span>
          <span className="side-state">
            <span aria-hidden><StatusDot key={w.status} w={w} pop={pop} /></span>
            <StatusPill w={w} />
            {since ? <WorkingTime since={since} /> : null}
            <QueueCount count={w.queued} />
          </span>
          {/* Under the title, what it last said (sessionLine.tsx); its draft only once it's not the one open. */}
          {/* In the one list nothing groups them: the Space (or project) it belongs to leads the line. */}
          {(said !== null || machine || spaceName) && (
            <span className="side-snippet">
              {spaceName && <span className="side-space">{spaceName}</span>}
              {spaceName && (machine || said !== null) && ' · '}
              {machine}
              {machine && said !== null && ' · '}
              {said}
            </span>
          )}
        </span>
        {w.supervision?.role === 'chief' && (
          <span className="count chief-tag" title={w.supervision.space ? `Chief of Staff · ${w.supervision.space}` : 'Chief of Staff'}>
            CoS
          </span>
        )}
        {/* The model is in the title's tooltip and the session's header: the row keeps its room for the title. */}
        {/* The group already names the project; a shell elsewhere in it says where. */}
        {/* Its last folder ("…/components"): the end of a path is the part that tells them apart. */}
        {!w.agent && subdir(w) && <span className="side-model mono" title={subdir(w)}>{lastFolder(subdir(w))}</span>}
        {w.fork && (
          <span className="count" title={w.fork.parentTitle ? `Fork of ${w.fork.parentTitle}` : `${w.fork.forks} fork${w.fork.forks === 1 ? '' : 's'}`}>
            ⑂{w.fork.forks > 0 ? w.fork.forks : ''}
          </span>
        )}
        <ScmMark scm={w.scm} />

        {w.terminal && <span className={`terminal-indicator${w.terminal.busy ? ' busy' : ''}`} title={w.terminal.busy ? `Attached terminal running ${w.terminal.command}` : 'Terminal attached'} aria-label={w.terminal.busy ? 'Attached terminal active' : 'Terminal attached'}><Icon name="terminal" size={13} /></span>}
      </a>
      <button
        className="row-kill"
        title={`Terminate session (kill ${w.id})`}
        aria-label={`Terminate ${w.title}`}
        onClick={(e) => {
          e.stopPropagation();
          void confirmTerminate(w).then((ok) => {
            if (ok) api.kill(w);
          });
        }}
      >
        <Icon name="trash" size={14} />
      </button>
      <button ref={more} className="row-more" aria-label={`Actions for ${w.title}`} aria-expanded={menu} onClick={() => api.setMenuKey(menu ? null : w.key)}>
        <Icon name="more" size={14} />
      </button>
      <AhMenu label={`Actions for ${w.title}`} trigger={more} returnFocus={row} open={menu} onOpenChange={(open) => api.setMenuKey(open ? w.key : null)} items={items} className="row-menu" />
    </div>
  );
});
