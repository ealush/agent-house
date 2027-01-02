import { Fragment, memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { cutOff } from './errors.ts';
import { contextMenu } from './contextMenu.ts';
import { SESSION_THERE, machineName, machineNote, movesMachine } from './machines.ts';
import { SessionActionsContext } from './PressMenu.tsx';
import type { State, Win } from './api.ts';
import { askConfirm } from './ask.tsx';
import { AhMark, Icon, type IconName } from './icons.tsx';
import { ScmMark } from './scm.tsx';
import { FromDevice, HandoffContext } from './Handoff.tsx';
import { NewButton } from './PageHead.tsx';
import { age, look } from './agents.ts';
import { AgentLogo, shortModel } from './logos.tsx';
import { ORDERS, setGroupList, setSessionOrder, setSessionSort, SORTS, toggleFolded, useFoldedGroups, useSavedGroups, useSessionOrder, useSessionSort } from './groupOrder.ts';
import { asNow, capital, counts, teamLine, useOnly, useSteady, type Doing } from './inboxLayout.ts';
import { useNow } from './clock.ts';
import { besides, blockOf, chief, lastActive, movedSessionOrders, PINNED_SECTION, RECENT_SECTION, saveGroupMove, sidebarSections, teamsOf, type SessionOrder, type SessionSort } from './sessionOrder.ts';
import { inProject, NOT_IN_A_SPACE, placedSpace, storedProject, type InboxProject, type SpacedHosts } from './inboxProject.ts';
import { filters, MenuButton, radios, spaceChoices } from './spaceChoices.tsx';
import { spaceOn, type HostSpaces } from './spaces.ts';
import { commandLabel, runCommand, runCommandSoon, type CommandId } from './shortcuts.ts';
import { shortcutTitle, useShortcutRevision } from './shortcuts.tsx';
import { Glide } from './Glide.tsx';
import { useFlip } from './useFlip.ts';
import { AhMenu, under, type MenuEntry } from './AhMenu.tsx';
import { copySessionLink } from './selection.ts';
import { canShare, shareLink } from './share.ts';
import { elsewhere, opensElsewhere, sessionLink } from './sessionKeys.ts';
import { needsYou, needWords, statusWord, unseen } from './status.ts';
import { needsBy } from './needsPlace.ts';
import { StatusMark } from './states.tsx';
import { doing as line, lineText, snippet } from './sessionLine.tsx';

export type Page = 'briefing' | 'inbox' | 'settings' | 'review' | 'notes' | 'jobs' | 'usage';

type Props = {
  /** Workspaces 1–9: where you are, and which hold something. */
  workspaces?: { current: number; used: number[] };
  onWorkspace?: (n: number) => void;
  state: State | null;
  error: string | null;
  /** Null on New session, which is a place of its own (`starting`). */
  page: Page | null;
  starting: boolean;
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
  /** The one Space whose sessions are listed (the Inbox's choice too), null for all; those there are to choose from, and every host's list of them. */
  space: InboxProject | null;
  spaces: InboxProject[];
  spaced: SpacedHosts;
  lists: HostSpaces[];
  onSpace: (p: InboxProject | null) => void;
  /** The Spaces made on this host, the empty ones too. */
  made: string[];
  /** Their list has been read. Until then `made` is empty for want of an answer. */
  madeRead: boolean;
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

/** Drawn again only as one of `of` changes, not with every word a host says: the heading's menus. */
const Held = memo(({ children }: { of: unknown[]; children: ReactNode }) => children, (a, b) => JSON.stringify(a.of) === JSON.stringify(b.of));

/** Which sessions the list shows, and how it's grouped and ordered (what Settings → Appearance has), where the list is. */
const Arrange = ({ sort, order, multiHost, windows, only, pick }: { sort: SessionSort; order: SessionOrder; multiHost: boolean; windows: Win[]; only: Doing | null; pick: (d: Doing | null) => void }) => (
  <MenuButton named={ARRANGE} label={only ? `${ARRANGE}: ${capital(only)}` : ARRANGE} className="label-add side-arrange" data-on={only} align="end" items={[
    { section: 'Show', id: 'show', radio: true, items: filters(windows, only, pick) },
    { section: 'Group by', id: 'group-by', radio: true, items: radios(SORTS.map((o) => ({ id: o.id, label: o.id === 'recent' ? 'None' : multiHost ? 'Host' : 'Space' })), sort, setSessionSort) },
    { section: 'Order', id: 'order', radio: true, items: radios(ORDERS, order, setSessionOrder) },
  ]}>
    <Icon name="sliders" size={14} />
  </MenuButton>
);

const ARRANGE = 'Filter, group and order';

/** Desktop navigation: inbox, hosts, and every live session grouped by host (or project). */
/** A shell's folder inside its project ("web/gui"), or "" at the project root. */
const lastFolder = (path: string) => (path.includes('/') ? `…/${path.replace(/\/+$/, '').split('/').pop()}` : path);

function subdir(w: Win): string {
  if (w.cwd === w.projectPath) return '';
  return w.cwd.startsWith(`${w.projectPath}/`) ? w.cwd.slice(w.projectPath.length + 1) : w.cwd;
}

export function Sidebar({ workspaces, onWorkspace, state, error, page, starting, selected, visibleKeys, device, onPage, onSelect, onSearch, onNew, onOpenSpace, onNewSpace, space, spaces, spaced, lists, onSpace, made, madeRead, onWorktrees, onReorder, onKill, onFork, onDragSession, onCollapse }: Props) {
  useShortcutRevision();
  const windows = state?.windows ?? [];
  /** A page this ah has. Until it says, every one: they come with the ah that serves this page, and showing them later moved the list under them. */
  const has = (feature: string) => !state || (state.features?.[feature] ?? 0) > 0;
  const visible = new Set(visibleKeys);
  // The Inbox's one number: everything there that waits for you, whichever page it came from. The
  // pages it came from don't say it again.
  const needs = needsYou(state);
  const multiHost = (state?.hosts.length ?? 0) > 1;
  const savedGroups = useSavedGroups(multiHost);
  const [drag, setDrag] = useState<{ kind: 'session'; key: string } | { kind: 'group'; id: string } | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);
  const [overAfter, setOverAfter] = useState(false);
  const [overGroup, setOverGroup] = useState<string | null>(null);
  const [menuKey, setMenuKey] = useState<string | null>(null);

  const sort = useSessionSort();
  const order = useSessionOrder();
  const folded = useFoldedGroups();
  const listed = windows.filter((w) => inProject(w, space, spaced));
  const { only: doingOnly, pick, shows, tally } = useOnly(listed);
  // Nothing starts or ends under your hand: the rows stand while you're at them (inboxLayout.ts).
  const { it, mine, on: holding } = useSteady([sort, order, multiHost, savedGroups, made, storedProject(space), doingOnly].join('\n'), () => sidebarSections(listed.filter(shows), multiHost, savedGroups, sort, space || doingOnly ? [] : made, order));
  const now = asNow(windows);
  const sections = it.map((s) => ({ ...s, windows: now(s.windows) }));
  const [showing, changed] = tally(sections.flatMap((s) => s.windows));
  const pinned = sections.find((s) => s.id === PINNED_SECTION);
  const blocks = sections.filter((s) => s !== pinned);
  /** The chosen Space's own block: the list's heading has its name, so it has none. */
  const only = space && blocks.length === 1 ? blocks[0] : null;
  // And how many of them are in each block below: questions, reviews and sessions cut off too, which no row there shows.
  const up = new Set(pinned?.windows.map((w) => w.key));
  const inBlock = (x: { project: string; space?: string | null; host: string; key?: string }) => { const b = blockOf(x, multiHost); return x.key && up.has(x.key) ? PINNED_SECTION : `${b.kind}\n${b.name}`; };
  const needsThere = state ? needsBy(state, inBlock) : new Map<string, number>();
  /** Those it can be dragged among, only where the order is yours to set: what's pinned and the Chiefs always, the rest when it's ordered as arranged. */
  const groupOf = (w: Win) => (w.pinned || chief(w) || (order === 'manual' && sort !== 'recent') ? besides(sections.find((s) => s.windows.some((x) => x.key === w.key))?.windows ?? [], w) : []);
  const firstProject = sections.find((s) => s.kind === 'project')?.id;
  const flip = useFlip<HTMLDivElement>(sections.map((s) => `${s.id}:${s.windows.map((w) => w.key).join(',')}`).join('|'), madeRead, true);

  function dropSession(group: Win[], target: Win, after: boolean) {
    if (drag?.kind !== 'session') return;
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
    setGroupList(multiHost ? 'host' : 'project', saveGroupMove(blocks.map((section) => section.id), savedGroups, drag.id, targetId, after));
  }

  // The rows are memoized (SideRow): a state patch draws the row it changed, not every row.
  // What they do reaches the latest state and props through here.
  const actions = useContext(SessionActionsContext);
  const onMove = actions?.move;
  const latest = useRef({ groupOf, mine, drag, onSelect, onKill, onFork, onMove, onDragSession, dropSession, nudgeSession });
  latest.current = { groupOf, mine, drag, onSelect, onKill, onFork, onMove, onDragSession, dropSession, nudgeSession };
  const rowApi = useMemo<SideRowApi>(() => {
    const mine = () => latest.current.mine();
    const groupOf = (w: Win) => latest.current.groupOf(w);
    return {
      // A menu that closes has done something, or a drag is over: what you do shows at once.
      setMenuKey: (key) => (key || mine(), setMenuKey(key)),
      select: (key) => latest.current.onSelect(key),
      kill: (w) => (mine(), latest.current.onKill(w)),
      fork: (w) => latest.current.onFork?.(w),
      move: (w) => latest.current.onMove?.(w),
      dragStart: (w) => {
        setMenuKey(null);
        setDrag({ kind: 'session', key: w.key });
        latest.current.onDragSession?.(w);
      },
      dragEnd: () => {
        mine();
        setDrag(null);
        setOverKey(null);
        setOverGroup(null);
      },
      groupDrag: () => latest.current.drag?.kind === 'group',
      dragOver: (w, after) => {
        const d = latest.current.drag;
        if (d?.kind !== 'session' || d.key === w.key || !groupOf(w).some((x) => x.key === d.key)) return false;
        setOverKey(w.key);
        setOverAfter(after);
        return true;
      },
      dragLeave: (w) => setOverKey((k) => (k === w.key ? null : k)),
      drop: (w, after) => {
        setOverKey(null);
        latest.current.dropSession(groupOf(w), w, after);
      },
      nudge: (w, dir) => (mine(), latest.current.nudgeSession(groupOf(w), w, dir)),
    };
  }, []);

  /** A block's rows: a Chief's workers behind one line until you open it, but for the session on screen. */
  const rows = (ws: Win[]) =>
    teamsOf(ws).flatMap(({ w, workers }) => {
      const id = `side:${w.key}`;
      const open = !!doingOnly || folded.has(id);
      // One of them waits: here nothing else leads to it, so the line names it. (In the Inbox its card does.)
      const waiting = open ? [] : workers.filter((x) => x.status === 'waiting');
      const asks = waiting.length;
      return [
        row(w),
        workers.length > 0 && !doingOnly && (
          <button key={id} type="button" className="side-more" aria-expanded={open} data-holds={open ? undefined : workers.map((x) => x.key).join(' ')} onClick={() => toggleFolded(id)}>
            <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} />
            {asks === 1 ? (
              <b className="one"><span className="one-name" dir="auto">{waiting[0].title}</span><span className="one-needs"> needs you</span></b>
            ) : (
              <span>
                {teamLine(workers, open || asks > 0)}
                {asks > 0 && <> · <b>{needWords(asks)}</b></>}
              </span>
            )}
          </button>
        ),
        ...workers.filter((x) => open || x.key === selected).map((x) => row(x, true)),
      ];
    });

  function row(w: Win, under = false) {
    // The dot pops when the status changes, not every time the sidebar draws it.
    if (shown.current.has(w.key) && shown.current.get(w.key) !== w.status) popped.current.set(w.key, w.status);
    const over = `${overKey === w.key ? (overAfter ? 'drop-after' : 'drop') : ''}${under ? ' of-team' : ''}`;
    return <SideRow key={w.key} w={w} menu={menuKey === w.key} over={over} dragging={drag?.kind === 'session' && drag.key === w.key} active={w.key === selected} seen={visible.has(w.key)} pop={popped.current.get(w.key) === w.status} canFork={!!onFork} there={!!actions?.works(w, SESSION_THERE)} canMove={w.host === state?.hostname && movesMachine(state, w.agent)} api={rowApi} spaceName={sort === 'recent' || up.has(w.key) ? w.space || w.project : undefined} />;
  }

  /** `said`: how many of them its rows below say themselves. The number is there for the rest. */
  const needsHere = (place: string, said: number) => {
    const n = needsThere.get(place) ?? 0;
    return n > said && <span className="side-needs" title={needWords(n)} aria-label={needWords(n)}>{n}</span>;
  };
  const needsIn = state ? needsBy(state, (x) => `${x.host}\n${placedSpace(x, spaced)}`) : new Map<string, number>();
  const spaceName = space ? space.name || NOT_IN_A_SPACE : '';
  const listName = spaceName || 'All sessions';
  /** A new session where these sessions are. A Space with nothing in it yet: New session finds its folder by its name. */
  const newIn = (name: string, isSpace: boolean, its: Win[], on?: string) => {
    const home = its.find((w) => !w.worktree) ?? its[0];
    const host = home?.host ?? on ?? state?.hostname ?? '';
    const chiefs = windows.filter((w) => w.host === host && w.supervision?.role === 'chief' && (w.supervision.space ?? w.space) === name);
    onNew({ cwd: home?.projectPath ?? '~', host, ...(isSpace ? { spaceContext: { name, host, chiefs } } : {}) });
  };
  /** Here: outside the Spaces it starts at home, whatever folders the others are in. */
  const newHere = () => space && newIn(space.name, !space.name || !!spaceOn(lists, space.host, space.name) || spaced.has(space.host), space.name ? windows.filter((w) => inProject(w, space, spaced)) : [], space.host);
  const newSpace = (
    <button type="button" className="label-add" title={shortcutTitle('New Space', 'new-project')} aria-label="New Space" onClick={() => onNewSpace()}>
      <Icon name="plus" size={12} />
    </button>
  );
  /** A page you go to now and then: an icon in the footer, its name in the tooltip. */
  const footPage = (to: Page, label: string, icon: IconName, command: CommandId) => (
    <button type="button" className={`icon-btn small${page === to && !selected ? ' on' : ''}`} aria-label={label} aria-current={page === to && !selected ? 'page' : undefined} title={shortcutTitle(label, command)} onClick={() => onPage(to)}>
      <Icon name={icon} size={16} />
    </button>
  );

  return (
    <nav
      className="sidebar"
      data-rove="button.nav-item, a.side-session, button.side-more"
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
        {/* The machine ah runs on. Connected is how it should be, so only being cut off is marked. */}
        <span className={`side-host${error ? ' off' : ''}`} title={error ? cutOff(error, state?.hostname ?? 'the host') : `Connected to ${state?.hostname ?? 'the host'} from this ${device}`}>
          {error && <span className="dot offline" />}
          <span className="side-host-name">{state?.hostname ?? device}</span>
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

      <button className="search" title={shortcutTitle(commandLabel('switcher'), 'switcher')} onClick={onSearch}>
        <Icon name="search" size={15} />
        <span>{commandLabel('switcher')}</span>
      </button>

      <div className="side-nav">
      <Glide match=".nav-item.on" className="side-glide" />
      <button className={`nav-item ${page === 'inbox' && !selected ? 'on' : ''}`} title={shortcutTitle('Inbox', 'go-inbox')} onClick={() => onPage('inbox')}>
        <Icon name="inbox" />
        <span className="grow">Inbox</span>
        {needs > 0 && <span className="count" data-rolls="" aria-label={`${needs} need${needs === 1 ? 's' : ''} you`}>{needs}</span>}
      </button>
      {has('briefing') && <button className={`nav-item ${page === 'briefing' && !selected ? 'on' : ''}`} onClick={() => onPage('briefing')}>
        <Icon name="history" /><span className="grow">Briefing</span>
      </button>}
      <button className={`nav-item ${page === 'review' && !selected ? 'on' : ''}`} title={shortcutTitle('Review', 'go-review')} onClick={() => onPage('review')}>
        <Icon name="stack" />
        <span className="grow">Review</span>
      </button>
      {has('notes') && (
        <button className={`nav-item ${page === 'notes' && !selected ? 'on' : ''}`} title={shortcutTitle('Notes', 'go-notes')} onClick={() => onPage('notes')}>
          <Icon name="note" />
          <span className="grow">Notes</span>
        </button>
      )}
      {has('jobs') && (
        <button className={`nav-item ${page === 'jobs' && !selected ? 'on' : ''}`} title={shortcutTitle('Jobs', 'go-jobs')} onClick={() => onPage('jobs')}>
          <Icon name="queue" />
          <span className="grow">Jobs</span>
        </button>
      )}
      </div>

      <div className="side-scroll" ref={flip} {...holding}>
        <Glide match=".side-session.on" className="side-glide" />
        {/* The groups below are the hosts that have sessions; one that can't be reached is said here. */}
        {multiHost &&
          state!.hosts
            .filter((h) => !h.online)
            .map((h) => (
              <div key={h.name} className="nav-item side-away">
                <span className="dot offline" />
                <span className="grow">{h.name}</span>
                <span className="count">offline</span>
              </div>
            ))}
        {/* Only what's there has a heading: with no Space yet, the projects lead, and New Space is on theirs. */}
        <div className="side-label side-head">
          {/* Whose sessions these are, and the menu that chooses. */}
          <Held of={[space, needs, multiHost, spaces, [...needsIn], lists, listName]}>
          <MenuButton named="Show sessions from" label={`Sessions shown: ${listName}`} title={listName} wrap="side-pick-wrap" className="side-pick" align="start" menuClass="project-menu" items={spaceChoices({ projects: spaces, lists, needs: (p) => (p ? (needsIn.get(`${p.host}\n${p.name}`) ?? 0) : needs), chosen: space, multiHost, onPick: onSpace, onNewSpace })}>
            <span className="side-pick-name" dir="auto">{listName}</span>
            <Icon name="chevron-down" size={12} />
          </MenuButton>
          </Held>
          {only && needsHere(only.id === RECENT_SECTION ? `${blockOf(only.windows[0], multiHost).kind}\n${blockOf(only.windows[0], multiHost).name}` : `${only.kind}\n${only.name}`, only.windows.filter((w) => w.status === 'waiting').length)}
          <Held of={[sort, order, multiHost, doingOnly, counts(listed)]}><Arrange sort={sort} order={order} multiHost={multiHost} windows={listed} only={doingOnly} pick={pick} /></Held>
          {space ? <button type="button" className="label-add" title={`New session in ${spaceName}`} aria-label={`New session in ${spaceName}`} onClick={newHere}><Icon name="plus" size={12} /></button> : newSpace}
        </div>
        {doingOnly && (
          <p className="side-only">
            <span>{capital(doingOnly)} <span className="count">{showing}</span> {changed}</span>
            <button type="button" className="btn ghost small" onClick={() => { pick(null); document.querySelector<HTMLElement>('.side-arrange')?.focus(); }}>Show all</button>
          </p>
        )}
        {space && !doingOnly && !sections.some((s) => s.windows.length) && <p className="side-none">Nothing running in <bdi>{spaceName}</bdi>.</p>}
        {pinned && (
          <section className="side-block side-pinned" aria-label="Pinned">{rows(pinned.windows)}</section>
        )}
        {blocks.map((section) => {
          const group = section.id;
          const ws = section.windows;
          // The latest-active list (Sort sessions → Recent activity) is one block with no header.
          if (group === RECENT_SECTION || section === only) return <section key={group} className="side-block">{rows(ws)}</section>;
          const shut = folded.has(group);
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
                {onOpenSpace && section.kind === 'space' ? (
                  <button
                    type="button"
                    className="side-space-btn"
                    title={`Open the Space ${section.name}`}
                    draggable={false}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={() => onOpenSpace(section.name, ws[0]?.host ?? state?.hostname ?? '')}
                  >
                    <span dir="auto">{section.name}</span>
                  </button>
                ) : (
                  <span className="grow" dir="auto" title={section.name}>{section.name}</span>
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
                      // Its own, also where they're all pinned.
                      newIn(section.name, section.kind === 'space', ws.length ? ws : windows.filter((w) => w.space === section.name), ws[0]?.host);
                    }}
                  >
                    <Icon name="plus" size={12} />
                  </button>
                )}
                {shut && (
                  <span className="side-count" aria-label={`${ws.length} session${ws.length === 1 ? '' : 's'}`}>
                    {ws.length}
                  </span>
                )}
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
                {needsHere(`${section.kind}\n${section.name}`, shut ? 0 : ws.filter((w) => w.status === 'waiting').length)}
              </div>
              {!shut && rows(ws)}
            </section>
            </Fragment>
          );
        })}
      </div>

      <footer className="side-foot">
        <NewButton label="New session" command="new-session" here={starting} onClick={() => onNew()} />
        <div className="side-foot-pages">
          <button type="button" className="icon-btn small" aria-label="Worktrees" title={shortcutTitle('Worktrees', 'worktrees')} onClick={onWorktrees}>
            <Icon name="branch" size={16} />
          </button>
          {has('usage') && footPage('usage', 'Usage', 'effort', 'go-usage')}
          {footPage('settings', 'Settings', 'gear', 'go-settings')}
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
  const now = useNow();
  const handoff = useContext(HandoffContext);
  // On a machine joined to this one: which, and whether it's there.
  const machine = machineNote(w, false);
  const itsMachine = machineName(w, false);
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
  /** One of the session's own commands: it opens, then the command runs there. */
  const inSession = (id: Parameters<typeof runCommandSoon>[0], label = commandLabel(id)): MenuEntry => ({
    id,
    label,
    onAction: go(() => {
      api.select(w.key);
      runCommandSoon(id);
    }),
  });
  const away = menu ? elsewhere() : null;
  const rest: MenuEntry[] = menu
    ? [
        ...(there ? [inSession('panel-terminal')] : []),
        ...(away ? [{ id: 'elsewhere', label: away.label, onAction: go(() => away.open(w.key)) }] : []),
        ...(canMove ? [{ id: 'move', label: commandLabel('move-machine'), onAction: go(() => api.move(w)) }] : []),
      ]
    : [];
  const lines = (rest: MenuEntry[]): MenuEntry[] => [
    { id: 'open', label: 'Open', onAction: go(() => api.select(w.key)) },
    inSession('rename'),
    ...(canFork && there && w.agent ? [{ id: 'fork', label: commandLabel('fork'), onAction: go(() => api.fork(w)) }] : []),
    ...(w.agent ? [inSession('send-to')] : []),
    inSession('pin', w.pinned ? 'Unpin' : undefined),
    { separator: true },
    // To paste into another session's box.
    { id: 'copy-link', label: 'Copy link', onAction: go(() => copySessionLink(w.key)) },
    ...(canShare ? [{ id: 'share', label: 'Share…', onAction: go(() => shareLink(sessionLink(w.key, location.origin), w.title)) }] : []),
    ...(handoff?.key === w.key ? [{ id: 'handoff', label: `Hide “From ${handoff.device}”`, onAction: go(handoff.dismiss) }] : []),
    ...rest,
    { separator: true },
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
  ];
  // Ten lines at most: with more than that, these few are one step further.
  const flat = menu ? lines(rest) : [];
  const items = flat.filter((e) => !('separator' in e)).length > 10 ? lines(under('more', 'More', rest)) : flat;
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
        className={`side-session ${w.agent ? '' : 'shellish'}${active ? ' on' : ''}${seen && !active ? ' visible' : ''}${unseen(w) ? ' unseen' : ''}${w.runsOn?.online === false ? ' away' : ''}`}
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
        }} aria-current={active ? true : undefined} title={[w.title, lineText(said).slice(0, 160), w.queued > 0 && `${w.queued} queued`, [spaceName, machine, w.cwd, modelLabel].filter(Boolean).join(' · ')].filter(Boolean).join('\n')}>
        <span className="chip sm">
          <AgentLogo id={w.agent} size={14} />
        </span>

        <span className="side-text">
          <span className="name" dir="auto">
            {w.pinned && <span className="pin-mark" role="img" aria-label="Pinned"><Icon name="pin" size={12} /></span>}
            {w.agent ? w.title : w.title === 'shell' ? w.command : w.title}
          </span>
        </span>
        {/* In the one list nothing groups them: a pointer has the Space (or project) in the tooltip, a finger beside the title. */}
        {spaceName && <span className="side-space" dir="auto">{spaceName}</span>}
        {w.supervision?.role === 'chief' && (
          <span className="count chief-tag" title={w.supervision.space ? `Chief of Staff · ${w.supervision.space}` : 'Chief of Staff'}>
            Chief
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
        <FromDevice session={w.key} />
        {/* On another machine: which. One on this one says nothing; one that can't be reached says so in its state's place. */}
        {itsMachine && <span className="side-machine"><bdi>{itsMachine}</bdi></span>}
        <StatusMark key={w.status} w={w} pop={pop} dense />
        {/idle|done|new/.test(statusWord(w)) && <span className="side-age">{age(lastActive(w), now)}</span>}
        {w.terminal && <span className={`terminal-indicator${w.terminal.busy ? ' busy' : ''}`} title={w.terminal.busy ? `Attached terminal running ${w.terminal.command}` : 'Terminal attached'} aria-label={w.terminal.busy ? 'Attached terminal active' : 'Terminal attached'}><Icon name="terminal" size={13} /></span>}
        {/* What it asks, has in its box or last said; with nothing yet, what runs there: a shell's folder, its name may be just "Shell". */}
        <span className="side-line" dir="auto">{(said === null && !w.agent && w.panes < 2 && w.project) || line(w, active || seen)}</span>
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
      <AhMenu label={`Actions for ${w.title}`} trigger={more} returnFocus={row} open={menu} onOpenChange={(open) => api.setMenuKey(open ? w.key : null)} items={items} beside className="row-menu" />
    </div>
  );
});
