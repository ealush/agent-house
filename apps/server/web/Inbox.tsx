import { inboxTeams, workingSince } from './activity.ts';
import { WorkingTime } from './WorkingTime.tsx';
import { Fragment, memo, Suspense, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { lazyRetry } from './hostReach.ts';
import { whenIdle } from './idle.ts';
import { DecisionCard } from './DecisionCard.tsx';
import { Notices } from './Notices.tsx';
import { InterruptedCard } from './InterruptedCard.tsx';
import type { HistoryItem, HostApi, ReviewAlert, SearchHit, State, Win } from './api.ts';
import { AskPanel, AskSummary } from './AskPanel.tsx';
import { KIND_LABEL } from './askView.ts';
import { useMayAnswer } from './askGuard.ts';
import { useStanding, useSteady } from './standing.ts';
import { ShortcutHint, shortcutTitle } from './shortcuts.tsx';
import { Icon } from './icons.tsx';
import { ScmMark } from './scm.tsx';
import { Reveal } from './Handoff.tsx';
import { age, look } from './agents.ts';
import { AgentLogo, shortModel } from './logos.tsx';
import { useSavedGroups } from './groupOrder.ts';
import { usePullRefresh } from './pull.ts';
import { opensElsewhere, sessionLink } from './sessionKeys.ts';
import { byRecency, lastActive, pinsFirst, sidebarSections } from './sessionOrder.ts';
import { Glide } from './Glide.tsx';
import { useFlip } from './useFlip.ts';
import { machineName, machineNote } from './machines.ts';
import { QueueCount, StatusPill } from './states.tsx';
import { statusCounts, statusParts, unseen } from './status.ts';
import { statusTones, type StatusLabel } from './statusColors.ts';
import { sessionLine, snippet } from './sessionLine.tsx';
import { SessionActionsContext, sessionItems, sessionSwipes, usePressMenu, type SessionActions } from './PressMenu.tsx';
import { useNow } from './clock.ts';
import { Swipe } from './Swipe.tsx';
import { canonicalProjectPath, chosenProject, inboxProjects, inProject, NOT_IN_A_SPACE, projectFolder, projectLabel, storedProject, type InboxProject } from './inboxProject.ts';
import { AhMenu, type MenuAction, type MenuEntry } from './AhMenu.tsx';
import { SpaceMenu, SpacePortal, spaceAbilities, type SpaceTool } from './SpacePortal.tsx';
import { chiefsInSpace } from './spacePortal.ts';
import { newSpace, plainSpaces, spaceOn, useSpaces } from './spaces.ts';

// Dialogs: loaded when one opens, not with the page.
const SpaceSettingsDialog = lazyRetry(() => import('./SpaceDialogs.tsx').then((m) => ({ default: m.SpaceSettingsDialog })));
// Search's results: asked for once the Inbox is up, so the field's first tap doesn't wait on them.
const loadSearch = () => import('./SearchResults.tsx');
const SearchResults = lazyRetry(() => loadSearch().then((m) => ({ default: m.SearchResults })));

export type InboxGroup = 'status' | 'host' | 'project';

type Props = {
  state: State;
  narrow: boolean;
  groupBy: InboxGroup;
  setGroupBy: (g: InboxGroup) => void;
  onOpen: (w: Win, reply?: boolean) => void;
  onOpenKey?: (key: string) => void;
  onAnswer: (w: Win, answer: 'approve' | 'deny') => void;
  clientFor: (host: string | undefined) => HostApi;
  /** Open New session; in a chosen Space, `where` carries its folder, host and Space Chief context. */
  onNew: (where?: { cwd?: string; host?: string; spaceContext?: { name: string; host: string; chiefs: Win[] }; prompt?: string; noteId?: string }) => void;
  refresh?: (host?: string) => Promise<State | null>;
  hostHome?: (host: string) => string;
  hostStateFor?: (host: string) => State | null | undefined;
  onSettings: () => void;
  /** The Notes page, from a phone's header (no sidebar there). */
  onNotes?: () => void;
  /** A note on the Notes page (a Space's, on a phone). */
  onOpenNote?: (id: string, o?: { focus?: boolean }) => void;
  /** Open a stack under review at a layer. */
  onReview?: (stack: string, pr?: number | null) => void;
  /** Continue a session from another device (Handoff), when there is one. */
  handoff?: React.ReactNode;
  /** An empty inbox offers the latest conversations to resume. */
  onResume?: (h: HistoryItem) => void;
  /** Opens an ended conversation where it was (an interrupted one, from its card). */
  onOpenHistory?: (h: HistoryItem) => void;
  /**
   * The search field's state. It lives with App, so a session opened from the results
   * comes back to the same search, as an iOS search does.
   */
  search: InboxSearch;
  setSearch: (s: InboxSearch) => void;
  /** Bumped to put the keyboard in the search field (⌃⇧5, a link to #search). */
  focusSearch: number;
  touch: boolean;
  onOpenHit: (host: string, hit: SearchHit, target?: number) => void;
  onForget: (h: HistoryItem) => void;
  onFork?: (h: HistoryItem) => void;
  onMove?: (h: HistoryItem) => void;
  /** A phone's Search is a tab (TabBar.tsx): its Cancel goes back to the tab it was tapped on. */
  onCancelSearch?: () => void;
  /** The project the Inbox shows (inboxProject.ts), as stored on this device; '' for all. */
  project: string;
  setProject: (stored: string) => void;
};

/** `open`: the Inbox shows search results instead of its sections, from the field's first focus until Cancel. */
export type InboxSearch = { open: boolean; query: string };

// The search is kept for this window, as the app keeps its scene's: a reload (or iOS bringing the
// home-screen app back) comes back to the same words, and its chips (searchFilter.ts), until Cancel.
// A search with neither is no work to come back to: the Inbox then.
const SEARCH_KEY = 'ah.search';
const FILTERS_KEY = 'ah.search.filters';
export function keptSearch(): InboxSearch {
  try {
    const k = JSON.parse(sessionStorage.getItem(SEARCH_KEY) ?? 'null');
    if (k && typeof k.query === 'string') return { open: !!k.open && (!!k.query || sessionStorage.getItem(FILTERS_KEY) !== null), query: k.query };
  } catch {}
  return { open: false, query: '' };
}
export function keepSearch(s: InboxSearch) {
  try {
    if (s.open || s.query) return sessionStorage.setItem(SEARCH_KEY, JSON.stringify(s));
    sessionStorage.removeItem(SEARCH_KEY);
    sessionStorage.removeItem(FILTERS_KEY);
  } catch {}
}

// A press on a result blurs the field before its click lands: a blur this soon after a
// press there is that press, and leaves search open for the row it opens.
const PRESS_MS = 800;


const where = (w: Win, machine: string | null) => {
  const spaceLabel = w.space && w.space !== w.project ? `${w.space} · ${w.project}` : (w.space || w.project);
  return [machine, spaceLabel].filter(Boolean).join(' · ');
};

/** The home screen: what's blocked on you first, then what's working, then the rest; or every session by project or host. */
export function Inbox({ state: all, project: storedChoice, setProject, narrow, groupBy, setGroupBy, onOpen, onOpenKey, onAnswer, clientFor, onNew: openNew, refresh, hostHome, hostStateFor, onSettings, onNotes, onOpenNote, onReview, handoff, onResume, onOpenHistory, search, setSearch, focusSearch, touch, onOpenHit, onForget, onFork, onMove, onCancelSearch }: Props) {
  // One Space, when one is chosen from the title: enters that Space's Portal (sessions, Chief of Staff, Space notes, files/artifacts, tasks, memory).
  // An empty plain Space is one too (server/spaces): its host lists it.
  const spaces = useSpaces(all, (h) => clientFor(h));
  const [spaceDialog, setSpaceDialog] = useState<'settings' | null>(null);
  // The hosts that say which Space each session is in (`spaces` 3): there a project is never a Space.
  const spaced = new Set(all.hosts.map((h) => h.name).filter((h) => ((hostStateFor?.(h) ?? (h === all.hostname ? all : null))?.features?.spaces ?? 0) >= 3));
  const projects = inboxProjects(all.windows, all.history, plainSpaces(spaces.lists), spaced);
  const chosen = chosenProject(storedChoice, projects);
  const hubSpaces = spaces.lists.find((l) => l.host === all.hostname);
  const chosenSpace = chosen?.name ? spaceOn(spaces.lists, chosen.host, chosen.name) : null;
  const state: State = chosen ? { ...all, windows: all.windows.filter((w) => inProject(w, chosen, spaced)), history: all.history.filter((h) => inProject(h, chosen, spaced)) } : all;
  const chosenLabel = chosen ? projectLabel(chosen, all.hosts.length > 1) : '';
  const spaceChiefs = chosen?.name ? chiefsInSpace(all.windows, chosen.name, chosen.host, spaced.has(chosen.host)) : [];
  // What the Space's menu asked of its page (a sheet, a new note, Start Chief), until it's done.
  const [spaceTool, setSpaceTool] = useState<SpaceTool | null>(null);
  const toolFor = chosen?.name ? `${chosen.host}\n${chosen.name}` : '';
  useEffect(() => setSpaceTool(null), [toolFor]);
  const chosenHostState = chosen ? (hostStateFor?.(chosen.host) ?? all) : all;
  const spaceMenu = chosen?.name ? (
    <SpaceMenu
      spaceName={chosen.name}
      path={chosenSpace?.path ? canonicalProjectPath(chosenSpace.path) : null}
      abilities={spaceAbilities({ space: chosenSpace, spaceName: chosen.name, host: chosen.host, home: hostHome ? hostHome(chosen.host) : all.home, windows: state.windows, allWindows: all.windows, hostState: chosenHostState })}
      narrow={narrow}
      onTool={setSpaceTool}
      onSettings={chosenSpace ? () => setSpaceDialog('settings') : undefined}
    />
  ) : null;
  // New session, with a Space chosen, starts in its first project (else its own folder) and offers its Chief(s) for supervision.
  const onNew = () => {
    if (!chosen) return openNew(undefined);
    if (!chosen.name) return openNew({ host: chosen.host, spaceContext: { name: '', host: chosen.host, chiefs: [] } });
    const attached = chosenSpace?.projects?.[0];
    const folder = spaced.has(chosen.host)
      ? { cwd: attached ?? chosenSpace?.path ?? undefined, host: chosen.host }
      : (projectFolder(chosen, all.windows, all.history) ?? (chosenSpace?.path ? { cwd: chosenSpace.path, host: chosen.host } : { host: chosen.host }));
    openNew({ ...folder, spaceContext: { name: chosen.name, host: chosen.host, chiefs: spaceChiefs } });
  };
  const cutOff = state.history.filter((h) => h.interrupted && h.host === state.hostname);
  // Sessions cut off by a crash or restart (server/interruptions), on the host you opened: one card per incident
  // (with a project chosen, the incidents that cut off one of its sessions).
  const incidents = (state.interruptions?.incidents ?? []).filter((i) => !chosen || cutOff.some((h) => h.interrupted!.incident === i.id));
  const recent = state.windows.length ? [] : state.history.filter((h) => !h.interrupted).slice(0, 3);
  const multiHost = state.hosts.length > 1;
  // Grouping by host says nothing with one host, so it is only offered with several.
  // A device that chose it then sees its sessions by project, the nearest grouping.
  const groups: InboxGroup[] = multiHost ? ['status', 'host', 'project'] : ['status', 'project'];
  const by = groupBy === 'host' && !multiHost ? 'project' : groupBy;
  const waiting = pinsFirst(state.windows.filter((w) => w.status === 'waiting'));
  const reviews = onReview ? (state.review?.alerts ?? []) : [];
  // Scheduled workflows waiting on you (server/jobs), on the host you opened.
  const decisions = state.jobs?.waiting ?? [];
  // What agents told you (server/notices), on the host you opened too.
  const notices = state.notices?.open.length ? state.notices : null;
  /** To a session on that host, while it runs. */
  const opener = (uid: string) => {
    const w = all.windows.find((x) => x.uid === uid && x.host === state.hostname);
    return w && (() => onOpen(w));
  };
  const needs = waiting.length + reviews.length + decisions.length + incidents.length;
  // One that moves up when another is answered comes under the finger that answered it.
  const steady = useSteady([...incidents.map((i) => i.id), ...waiting.map((w) => w.key), ...reviews.map((r) => `${r.stackId}:${r.pr}:${r.kind}`), ...decisions.map((d) => d.runId)]);
  const { rows: topLevel, workers } = useMemo(() => inboxTeams(state.windows), [state.windows]);
  const nestedWorking = state.windows.filter((w) => w.status === 'busy').length - topLevel.filter((w) => w.status === 'busy').length;
  const queued = state.windows.reduce((n, w) => n + w.queued, 0);
  const running = pinsFirst(topLevel.filter((w) => w.status === 'busy'));
  const rest = byRecency(topLevel.filter((w) => w.status === 'attention' || w.status === 'idle'));
  const flip = useFlip<HTMLDivElement>([by, waiting, running, rest, reviews.map((r) => ({ key: `${r.stackId}:${r.pr}:${r.kind}` }))].map((l) => (typeof l === 'string' ? l : l.map((w) => w.key).join(','))).join('|'));
  // Pulled down from its top on a phone: every host's sessions, asked again (pull.ts).
  usePullRefresh(flip, () => refresh?.() ?? Promise.resolve());
  const online = state.hosts.filter((h) => h.online).length;
  const seg = (
    <div className={`seg ${narrow ? 'inbox-seg' : ''}`} role="tablist" aria-label="Group by">
      <Glide match=".on" className="thumb" />
      {groups.map((g) => (
        <button key={g} role="tab" aria-selected={by === g} className={by === g ? 'on' : ''} onClick={() => setGroupBy(g)}>
          {g === 'project' ? 'Space' : g[0].toUpperCase() + g.slice(1)}
        </button>
      ))}
    </div>
  );

  // A phone has no sidebar to show hosts in: it says how many are up, when there is more than one.
  const hosts = narrow && state.hosts.length > 1 ? `${online} of ${state.hosts.length} hosts online. ` : '';
  // "All quiet." isn't true while sessions sit cut off by a crash.
  const cutCount = chosen ? cutOff.length : (state.interruptions?.count ?? 0);
  const cutWord = cutCount ? `${cutCount} interrupted.` : '';
  const counts = hosts + (cutCount && !state.windows.length ? cutWord : [statusCounts(state.windows), queued ? `${queued} queued.` : '', cutWord].filter(Boolean).join(' '));
  // The title names the project; with several hosts the tagline says which host's it is.
  const subtitle = chosen && multiHost ? `On ${chosen.host} · ${counts}` : counts;
  // The same sentence, each part in its state's color (the mock's "5 working 1 queued 1 limited").
  const parts = [
    ...statusParts(state.windows),
    ...(queued ? [{ text: `${queued} queued.`, word: 'queued' }] : []),
    ...(cutWord ? [{ text: cutWord, word: 'error' }] : []),
  ];
  const summary = !(cutCount && !state.windows.length) && parts.length > 0 && (
    <>
      {hosts}
      {chosen && multiHost ? `On ${chosen.host} · ` : ''}
      {parts.map((p, k) => (
        <Fragment key={p.word}>
          {k > 0 ? ' ' : ''}
          <span className="count-chip" data-tone={statusTones[p.word as StatusLabel] ?? 'quiet'}>{p.text}</span>
        </Fragment>
      ))}
    </>
  );

  const empty = state.windows.length === 0 && (
    <div className="empty-state">
      <p className="empty-title">{chosen ? `Nothing running in ${chosenLabel}.` : 'Nothing running.'}</p>
      <p className="hint">Start something new, or pick up where you left off.</p>
      <button className="btn light" onClick={onNew}>
        Start a session <ShortcutHint id="new-session" />
      </button>
      {recent.length > 0 && onResume && (
        <ul className="empty-recent">
          {recent.map((h) => (
            <li key={`${h.host}:${h.ref}`}>
              <button className="empty-recent-row" onClick={() => onResume(h)} title={`Resume ${h.title}`}>
                <span className="chip sm" style={{ '--agent': look(h.harness).color } as React.CSSProperties}>
                  <AgentLogo id={h.harness} size={13} />
                </span>
                <span className="grow"><bdi>{h.title}</bdi></span>
                <span className="when">{[h.project, age(h.at)].filter(Boolean).join(' · ')}</span>
                <span className="resume-word">Resume</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  const field = useRef<HTMLInputElement>(null);
  const pressed = useRef(0);
  /** The keyboard put away by a scroll of the results: still searching, words or none. */
  const scrolled = useRef(false);
  const bar = useRef<HTMLDivElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const { open: searching, query } = search;
  const searchRef = useRef(search);
  searchRef.current = search;
  useEffect(() => {
    if (focusSearch) field.current?.focus();
  }, [focusSearch]);
  useEffect(() => whenIdle(() => void loadSearch().catch(() => {})), []);
  // "/" finds, as in most lists a power user knows (GitHub, Gmail), unless you are typing.
  useEffect(() => {
    const slash = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [contenteditable="true"], .xterm, dialog')) return;
      e.preventDefault();
      field.current?.focus();
    };
    window.addEventListener('keydown', slash);
    return () => window.removeEventListener('keydown', slash);
  }, []);
  const cancel = () => {
    setSearch({ open: false, query: '' });
    field.current?.blur();
    onCancelSearch?.();
  };
  const searchBar = (
    <div className="inbox-search" ref={bar}>
      <label className="field">
        <input
          ref={field}
          type="search"
          value={query}
          // A phone's field shares its row with Cancel: the one word, as iOS's.
          placeholder={narrow ? 'Search' : 'Search sessions, past conversations and what was said'}
          aria-label="Search sessions and conversations"
          enterKeyHint="search"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          onFocus={() => !searchRef.current.open && setSearch({ ...searchRef.current, open: true })}
          onChange={(e) => setSearch({ open: true, query: e.target.value })}
          onBlur={(e) => {
            // An empty field let go of goes back to the Inbox; not for a press on a result
            // (the row it opens comes back to this search), the window losing focus, or Cancel.
            if (scrolled.current) return void (scrolled.current = false);
            // A phone's Search is a tab: it stays until Cancel or another tab.
            if (narrow || query || !document.hasFocus() || performance.now() - pressed.current < PRESS_MS) return;
            if (e.relatedTarget instanceof Node && (results.current?.contains(e.relatedTarget) || bar.current?.contains(e.relatedTarget))) return;
            setSearch({ open: false, query: '' });
          }}
          onKeyDown={(e) => {
            // The on-screen keyboard's Search key puts it away, to show what was found.
            if (e.key === 'Enter' && document.documentElement.dataset.keyboard !== undefined) return e.currentTarget.blur();
            // Down from the field lands on the first row; Enter opens it.
            const first = e.currentTarget.closest('.page')?.querySelector<HTMLElement>('.search-lists .row, .search-lists button.resume, button.search-hit-head');
            if (first && (e.key === 'ArrowDown' || e.key === 'Enter')) {
              e.preventDefault();
              if (e.key === 'Enter') first.click();
              else first.focus();
            } else if (e.key === 'Escape') {
              // Clears first; an empty field leaves search, back to the Inbox.
              e.preventDefault();
              if (query) setSearch({ open: true, query: '' });
              else cancel();
            }
          }}
        />
      </label>
      {searching && (
        <button className="btn ghost inbox-search-cancel" onPointerDown={(e) => e.preventDefault()} onClick={cancel}>
          Cancel
        </button>
      )}
    </div>
  );

  return (
    <div className="page mission-inbox" data-title={chosen ? chosen.name || NOT_IN_A_SPACE : 'Inbox'} ref={flip} data-rove={searching ? 'a.row, button.row, button.resume, button.search-hit-head' : 'button.card-title, a.row, button.empty-recent-row'}>
      <header className="page-head">
        <div className="grow">
          {narrow && searching ? (
            <h1 className="page-title">
              Search<span className="period">.</span>
            </h1>
          ) : (
          <h1 className="page-title">
            <ProjectMenu
              projects={projects}
              virtualSpaceKeys={new Set(plainSpaces(spaces.lists).map((s) => `${s.host}\n${s.project}`))}
              detailOf={(p) => (spaceOn(spaces.lists, p.host, p.name)?.projects ?? []).map((x) => x.split('/').pop()).join(', ')}
              chosen={chosen}
              multiHost={all.hosts.length > 1}
              narrow={narrow}
              onPick={(p) => setProject(storedProject(p))}
              onNewSpace={hubSpaces ? () => newSpace() : undefined}
            />
          </h1>
          )}
          {/* While searching, the app's line says what it searches (SearchPage.swift): the counts are the Inbox's. */}
          <p className="tagline">{narrow && searching ? (chosen ? `In ${chosenLabel}.` : 'Sessions, History and what was said, on every host.') : summary || subtitle}</p>
        </div>
        {narrow ? (
          <>
            {/* A phone has no sidebar: its notes are a button away, beside Settings. */}
            {spaceMenu}
            {/* In a Space, its notes are its page's (Sessions · Notes). */}
            {onNotes && !chosen?.name && (state.features?.notes ?? 0) > 0 && (
              <button className="icon-btn round" onClick={onNotes} aria-label="Notes">
                <Icon name="note" size={18} />
              </button>
            )}
            <button className="icon-btn round" onClick={onSettings} aria-label="Settings">
              <Icon name="gear" size={18} />
            </button>
            <button className="icon-btn round light" onClick={onNew} aria-label="New session">
              <Icon name="plus" size={22} />
            </button>
          </>
        ) : (
          <>
            {!searching && !chosen && seg}
            {spaceMenu}
            <button className="btn light" onClick={onNew}>
              New session
            </button>
          </>
        )}
      </header>
      {/* Outside the title: a dialog there would wear the heading's type. */}
      <Suspense fallback={null}>
      {spaceDialog === 'settings' && chosen && chosenSpace && (
        <SpaceSettingsDialog
          client={clientFor(chosen.host)}
          host={chosen.host}
          space={chosenSpace}
          multiHost={all.hosts.length > 1}
          supportsSpaceContext={((hostStateFor?.(chosen.host) ?? all).features?.spaces ?? 0) >= 2}
          extra={all.windows.filter((w) => w.host === chosen.host).map((w) => w.projectPath)}
          onChanged={() => spaces.reload()}
          onClose={() => setSpaceDialog(null)}
          onRenamed={
            ((hostStateFor?.(chosen.host) ?? all).features?.spaces ?? 0) >= 4
              ? (name) => {
                  setSpaceDialog(null);
                  setProject(storedProject({ name, host: chosen.host }));
                  spaces.reload();
                }
              : undefined
          }
          onRemoved={() => {
            setSpaceDialog(null);
            setProject('');
            spaces.reload();
          }}
        />
      )}
      </Suspense>
      {/* A phone's search field is Search's tab's (TabBar.tsx), not the Inbox's. */}
      {(!narrow || searching) && searchBar}
      {searching ? (
        <div
          ref={results}
          onPointerDownCapture={() => (pressed.current = performance.now())}
          onPointerUpCapture={() => (pressed.current = performance.now())}
          // A thumb scrolling the results puts the keyboard away, to see them (iOS's scrollDismissesKeyboard).
          onTouchMove={() => {
            if (document.activeElement !== field.current) return;
            scrolled.current = true;
            field.current?.blur();
          }}
        >
          <Suspense fallback={null}>
            <SearchResults query={query} project={chosen} client={clientFor(state.hostname)} onOpenHit={onOpenHit} state={state} narrow={narrow} touch={touch} onOpen={onOpen} onResume={(h) => onResume?.(h)} onForget={onForget} onFork={onFork} onMove={onMove} onOpenNote={onOpenNote} />
          </Suspense>
        </div>
      ) : (() => {
        const sessionContent = (
          <>
            {/* A phone's header has no room beside the title: the grouping gets its own row under it (not inside a single Space Portal). */}
            {narrow && !chosen && state.windows.length > 0 && seg}
            <Reveal>{handoff}</Reveal>

            {!incidents.length && empty}

            {/* What needs you leads in every grouping, as cards; the rows below leave those sessions out. */}
            {needs > 0 && (
              <>
                <h2 className="section-label waiting first" data-flip="h:waiting">
                  Needs you <span className="count">{needs}</span>
                </h2>
                <div className="cards requests" onClickCapture={steady}>
                  {incidents.map((i) => (
                    <InterruptedCard key={i.id} incident={i} sessions={cutOff.filter((h) => h.interrupted!.incident === i.id).sort((a, b) => Number(b.interrupted!.midTurn) - Number(a.interrupted!.midTurn))} client={clientFor(state.hostname)} onOpen={(h) => (onOpenHistory ?? onResume)?.(h)} />
                  ))}
                  {waiting.map((w) => (
                    <AskCard key={w.key} w={w} client={clientFor(w.host)} multiHost={multiHost} narrow={narrow} onOpen={onOpen} onAnswer={onAnswer} />
                  ))}
                  {reviews.map((r) => (
                    <ReviewCard key={`${r.stackId}:${r.pr}:${r.kind}`} r={r} onOpen={() => onReview!(r.stackId, r.pr)} />
                  ))}
                  {decisions.map((d) => (
                    <DecisionCard key={d.runId} d={d} client={clientFor(state.hostname)} onOpen={d.from && opener(d.from.uid)} />
                  ))}
                </div>
              </>
            )}
            {notices && <Notices notices={notices} client={clientFor(state.hostname)} first={!needs} onOpen={opener} />}
            {!chosen && by !== 'status' ? (
              <Grouped windows={state.windows.filter((w) => w.status !== 'waiting')} allWindows={all.windows} by={by} multiHost={multiHost} narrow={narrow} onOpen={onOpen} below={needs > 0 || !!notices} />
            ) : (
              <>
                {running.length > 0 && (
                  <>
                    <h2 className={`section-label busy ${needs || notices ? '' : 'first'}`} data-flip="h:running">
                      Working <span className="count">{running.length}{nestedWorking > 0 ? ` + ${nestedWorking} worker${nestedWorking === 1 ? '' : 's'}` : ''}</span>
                    </h2>
                    {!narrow && <ListHead flip="lh:running" />}
                    <Rows windows={running} teams={workers} allWindows={all.windows} multiHost={multiHost} narrow={narrow} onOpen={onOpen} inProject={!!chosen} />
                  </>
                )}
                {rest.length > 0 && (
                  <>
                    <h2 className={`section-label ${needs || notices || running.length ? '' : 'first'}`} data-flip="h:rest">Other sessions <span className="count">{rest.length}</span></h2>
                    {!narrow && <ListHead flip="lh:rest" />}
                    <Rows windows={rest} teams={workers} allWindows={all.windows} multiHost={multiHost} narrow={narrow} onOpen={onOpen} quiet inProject={!!chosen} />
                  </>
                )}
              </>
            )}
            {incidents.length > 0 && empty}
          </>
        );
        if (!chosen || !chosen.name) return sessionContent;
        return (
          <SpacePortal
            space={chosenSpace}
            spaceName={chosen.name}
            host={chosen.host}
            home={hostHome ? hostHome(chosen.host) : all.home}
            windows={state.windows}
            allWindows={all.windows}
            state={all}
            hostState={chosenHostState}
            client={clientFor(chosen.host)}
            narrow={narrow}
            onOpen={(w) => onOpen(w)}
            onOpenKey={(k) => (onOpenKey ? onOpenKey(k) : undefined)}
            onNewSession={onNew}
            onNoteSession={(o) => openNew(o)}
            onOpenNote={(id, o) => onOpenNote?.(id, o)}
            tool={spaceTool}
            onTool={setSpaceTool}
            refresh={refresh ?? (async () => null)}
          >
            {sessionContent}
          </SpacePortal>
        );
      })()}
    </div>
  );
}

/**
 * The Inbox's title, and the menu it opens: All Spaces, then every Space with a session or
 * a conversation (and every plain one), then New Space… (docs/spec/17-spaces.md); the shown
 * Space's settings are its own menu's (SpaceMenu). A desktop's drops from the title; a phone's is an action sheet,
 * as its other menus are. Arrows move, Enter picks, Escape closes.
 */
function ProjectMenu({ projects, virtualSpaceKeys, detailOf, chosen, multiHost, narrow, onPick, onNewSpace }: { projects: InboxProject[]; virtualSpaceKeys: Set<string>; detailOf: (p: InboxProject) => string; chosen: InboxProject | null; multiHost: boolean; narrow: boolean; onPick: (p: InboxProject | null) => void; onNewSpace?: () => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const item = (p: InboxProject | null): MenuAction => {
    const detail = p?.name ? detailOf(p) : '';
    const label = p ? projectLabel(p, multiHost) : 'All sessions';
    return {
      id: p ? `${p.host}\n${p.name}` : 'all',
      label,
      checked: p ? !!chosen && p.name === chosen.name && p.host === chosen.host : !chosen,
      className: p && !p.name ? 'menu-none' : undefined,
      labelClassName: 'grow menu-item-text',
      detail: detail || undefined,
      onAction: () => onPick(p),
    };
  };
  const virtualSpaces = projects.filter((p) => virtualSpaceKeys.has(`${p.host}\n${p.name}`));
  // Not in a Space (name ''): a spaces 3 host's sessions in none, after the Spaces.
  const none = projects.filter((p) => !p.name);
  // An older host's projects, which were its Spaces.
  const repoProjects = projects.filter((p) => p.name && !virtualSpaceKeys.has(`${p.host}\n${p.name}`));
  // One choice across them all: each block is a group of radio items.
  const items: MenuEntry[] = [
    { section: '', label: 'All', id: 'all-group', radio: true, items: [item(null)] },
    ...(virtualSpaces.length > 0 ? [{ section: 'Spaces', id: 'spaces', radio: true, items: virtualSpaces.map(item) }] : []),
    ...(none.length > 0 ? [{ section: '', label: 'Not in a Space', id: 'none', radio: true, items: none.map(item) }] : []),
    ...(repoProjects.length > 0 ? [{ section: virtualSpaces.length > 0 ? 'Projects' : '', label: 'Projects', id: 'projects', radio: true, items: repoProjects.map(item) }] : []),
    ...(onNewSpace ? [{ separator: true } as const, { id: 'new-space', label: 'New Space…', onAction: onNewSpace, end: <Icon name="plus" size={15} /> }] : []),
  ];
  return (
    <span className="menu-wrap title-menu">
      <button ref={button} type="button" className={`title-pick ${chosen ? 'chosen' : ''}`} aria-haspopup="menu" aria-expanded={open} title={chosen ? `Showing ${projectLabel(chosen, multiHost)} only` : 'Show one Space only'} onClick={() => setOpen(!open)}>
        {/* A Space's name stands in for "Inbox"; a long one ends in an ellipsis, as an iOS title does. */}
        <span className="title-name">
          {chosen ? chosen.name || NOT_IN_A_SPACE : 'Inbox'}
          <span className="period">.</span>
        </span>
        <Icon name="chevron-down" size={narrow ? 18 : 16} />
      </button>
      <AhMenu label="Show sessions from" trigger={button} open={open} onOpenChange={setOpen} sheet={narrow} items={items} className="project-menu" />
    </span>
  );
}

function AskCard({ w, client, multiHost, narrow, onOpen, onAnswer }: { w: Win; client: HostApi; multiHost: boolean; narrow: boolean; onOpen: Props['onOpen']; onAnswer: Props['onAnswer'] }) {
  const { color, name } = look(w.agent);
  const modelLabel = shortModel(w.model);
  const ask = w.ask;
  const may = useMayAnswer(w);
  const standing = useStanding(w);
  // Answerable right here: the agent's questions, the rows of its picker, or the
  // screen in front of its prompt (its link, code and box).
  const inline = !!ask && ((ask.kind === 'choice' && (!!ask.questions?.length || !!ask.dialog)) || !!ask.options?.length || !!ask.gate);
  const form = ask?.kind === 'choice' && inline;
  return (
    <article
      className="card card-needs"
      data-flip={w.key}
      style={{ '--agent': color } as React.CSSProperties}
      {...standing}
      onKeyDown={(e) => {
        // The keys drawn on the choices answer from anywhere on the card, the title
        // included (where ↓ lands), not only once Tab has reached the choices.
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || !/^[1-9]$/.test(e.key)) return;
        if ((e.target as HTMLElement).closest('.ask-options, input, textarea, [contenteditable="true"]')) return;
        const option = e.currentTarget.querySelectorAll<HTMLButtonElement>('.ask-options .ask-option')[Number(e.key) - 1];
        if (!option || option.getAttribute('aria-disabled') === 'true') return;
        e.preventDefault();
        option.focus();
        option.click();
      }}
    >
      <div className="card-head">
        <span className="glow">
          <span className="chip">
            <AgentLogo id={w.agent} />
          </span>
        </span>
        <button className="card-title" onClick={() => onOpen(w)}>
          <bdi>{w.title}</bdi>
        </button>
        <span className="card-age">{age(lastActive(w))}</span>
      </div>
      {/* The same summary the session shows: what it wants, the command or the question, the screen on request. */}
      {ask && (form ? <div className="card-kind">{KIND_LABEL[ask.kind]}</div> : <AskSummary w={w} terminalText={!narrow} />)}
      {inline && <AskPanel w={w} client={client} onAnswer={onAnswer} compact guarded />}
      <div className="card-foot">
        {inline ? (
          <button className="btn" onClick={() => onOpen(w)}>
            Open
          </button>
        ) : w.answerable ? (
          <>
            <button className="btn primary" title={shortcutTitle('Approve', 'approve')} onClick={() => may() && onAnswer(w, 'approve')}>
              Approve
            </button>
            <button className="btn" title={shortcutTitle('Deny', 'deny')} onClick={() => may() && onAnswer(w, 'deny')}>
              Deny
            </button>
          </>
        ) : (
          <>
            {narrow && (
              <button className="btn" onClick={() => onOpen(w)}>
                Open
              </button>
            )}
            <button className="btn primary" title={shortcutTitle('Reply', 'reply')} onClick={() => onOpen(w, true)}>
              Reply
            </button>
            {!narrow && (
              <button className="btn" onClick={() => onOpen(w)}>
                Open
              </button>
            )}
          </>
        )}
        <span className="meta">
          {[name, modelLabel, where(w, machineNote(w, multiHost))].filter(Boolean).map((t) => (
            <span key={t} className="tag">{t}</span>
          ))}
        </span>
      </div>
    </article>
  );
}

const REVIEW_KIND = {
  rereview: { line: 'Updated since your review', action: 'Re-review' },
  nopush: { line: 'The agent finished without pushing', action: 'Open' },
  restack: { line: 'Needs a restack after a merge', action: 'Open' },
  ready: { line: 'Reviewed, checks pass, next in line', action: 'Merge…' },
} as const;

/** A layer of a stack under review that's waiting on you (server/review). */
function ReviewCard({ r, onOpen }: { r: ReviewAlert; onOpen: () => void }) {
  const k = REVIEW_KIND[r.kind];
  return (
    <article className="card card-needs card-review" data-flip={`${r.stackId}:${r.pr}:${r.kind}`}>
      <div className="card-head">
        <span className="glow">
          <span className="chip">
            <Icon name="diff" size={14} />
          </span>
        </span>
        <button className="card-title" onClick={onOpen}>
          {r.role ? `${r.role} · ` : ''}
          <bdi>{r.title}</bdi>
        </button>
        <span className="card-age">{r.at ? age(r.at) : ''}</span>
      </div>
      <div className="card-kind">{k.line}</div>
      <div className="card-foot">
        <button className="btn primary" onClick={onOpen}>
          {k.action}
        </button>
        <span className="meta">
          <span className="tag">{r.stackTitle}</span>
          <span className="tag">#{r.pr}</span>
        </span>
      </div>
    </article>
  );
}

/** Column headers over desktop session rows. */
function ListHead({ flip }: { flip: string }) {
  return (
    <div className="list-head" data-flip={flip} aria-hidden="true">
      {/* The first column is the agent's icon: too narrow for a word. */}
      <span />
      <span>Session</span>
      <span>Latest update</span>
      <span>Location</span>
      <span>Queue</span>
      <span>State</span>
      <span>Time</span>
    </div>
  );
}

/** `inProject`: the rows sit under their Space's heading, so they only show differing repo folders. */
export function Rows({ windows, teams, allWindows, multiHost, narrow, onOpen, quiet, inProject }: { windows: Win[]; teams?: Map<string, Win[]>; allWindows?: Win[]; multiHost: boolean; narrow: boolean; onOpen: Props['onOpen']; quiet?: boolean; inProject?: boolean }) {
  // A finger held on a row: its menu, as iOS lists open one (PressMenu.tsx).
  const actions = useContext(SessionActionsContext);
  const { bind, menu } = usePressMenu();
  const lookup = allWindows ?? windows;
  // The rows are memoized: what they call reaches the latest props through here, so a state
  // patch draws the row it changed, not every row (each new handler would draw them all).
  const latest = useRef({ onOpen, actions, bind });
  latest.current = { onOpen, actions, bind };
  const api = useMemo<RowApi>(
    () => ({
      open: (w) => latest.current.onOpen(w),
      bind: (items) => latest.current.bind(items),
      actions: {
        open: (w) => latest.current.actions?.open(w),
        pin: (w) => latest.current.actions?.pin(w),
        fork: (w) => latest.current.actions?.fork(w),
        kill: (w) => latest.current.actions?.kill(w),
        works: (x, version) => !!latest.current.actions?.works(x, version),
        agentsOn: (x) => latest.current.actions?.agentsOn(x) ?? null,
        machines: (host) => latest.current.actions?.machines(host) ?? [],
        find: (host, uid) => latest.current.actions?.find(host, uid) ?? null,
        movable: (host, agent) => !!latest.current.actions?.movable(host, agent),
        move: (w) => latest.current.actions?.move(w),
      },
    }),
    [],
  );
  return (
    <ul className="rows">
      {menu}
      {windows.map((w) => {
        const manager = w.supervision?.managedBy ? (lookup.find((x) => x.host === w.host && x.uid === w.supervision!.managedBy) ?? null) : null;
        return <SessionRow key={w.key} w={w} workers={teams?.get(w.key)} manager={manager} multiHost={multiHost} narrow={narrow} quiet={!!quiet} inProject={!!inProject} acts={!!actions} api={api} />;
      })}
    </ul>
  );
}

type RowApi = { open: (w: Win) => void; bind: ReturnType<typeof usePressMenu>['bind']; actions: SessionActions };

/** One session in the Inbox: drawn again when it changed, or when its age's clock moves. */
const SessionRow = memo(function SessionRow({ w, workers, manager, multiHost, narrow, quiet, inProject, acts, api }: { w: Win; workers?: Win[]; manager: Win | null; multiHost: boolean; narrow: boolean; quiet: boolean; inProject: boolean; acts: boolean; api: RowApi }) {
  const now = useNow();
  const { color } = look(w.agent);
  const place = inProject
    ? [machineName(w, multiHost), w.space && w.space !== w.project ? w.project : null].filter(Boolean).join(' · ')
    : where(w, machineName(w, multiHost));
  const [expanded, setExpanded] = useState(false);
  const since = workingSince(w);
  const time = since ? <WorkingTime since={since} /> : age(lastActive(w), now);
  const pill = <StatusPill w={w} />;
  const working = workers?.filter((child) => child.status === 'busy').length;
  const team = workers && (
    <button type="button" className="team-disclosure" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={14} />
      {workers.length} worker{workers.length === 1 ? '' : 's'} · {working} working
    </button>
  );
  // What it last said, asks, or has waiting in its box (sessionLine.tsx), in Detail.
  const said = narrow ? null : snippet(w);
  return (
    <li className="session-entry" data-flip={w.key}>
      <Swipe actions={acts ? sessionSwipes(w, api.actions) : []}>
        {/* A link to the session: a click opens it here, ⌘/Ctrl or a middle click in a new tab (NAV-11). */}
        <a
          href={sessionLink(w.key, location.origin)}
          onAuxClick={(e) => void opensElsewhere(e)}
          draggable={false}
          className={`row session-entry-link ${quiet ? 'quiet' : ''}${unseen(w) ? ' unseen' : ''}`}
          style={{ '--agent': color } as React.CSSProperties}
          onClick={(e) => {
            if (opensElsewhere(e)) return;
            e.preventDefault();
            api.open(w);
          }}
          {...(acts ? api.bind(() => sessionItems(w, api.actions)) : {})}
        >
          <span className="chip">
            <AgentLogo id={w.agent} />
          </span>
          {narrow ? (
            <>
              <span className="stack">
                <span className="name">
                  <bdi>{w.title}</bdi>
                  {w.supervision?.role === 'chief' && <span className="chief-badge" style={{ marginLeft: 6 }}>Chief</span>}
                </span>
                <span className="sub">
                  {manager ? `Under ${manager.title || manager.name} · ` : ''}
                  {sessionLine(w, { project: !inProject, host: multiHost, status: true })}
                </span>
              </span>
              <span className="when">
                <span className="age"><QueueCount count={w.queued} />{time}</span>
                <span className="marks">
                  <ScmMark scm={w.scm} />
                  {pill}
                </span>
              </span>
            </>
          ) : (
            <>
              <span className="name"><bdi>{w.title}</bdi></span>
              <span className="detail">
                {w.supervision?.role === 'chief' && <strong>Chief · </strong>}
                {manager && <span>Under <bdi>{manager.title || manager.name}</bdi> · </span>}
                {said}
              </span>
              <span className="where" title={place}><bdi>{place}</bdi></span>
              <span className="message-count"><QueueCount count={w.queued} /></span>
              <span className="meta state-cell">{pill}</span>
              <span className="when"><ScmMark scm={w.scm} />{time}</span>
            </>
          )}
        </a>
      </Swipe>
      {team}
      {expanded && workers && (
        <ul className="rows team-rows">
          {workers.map((worker) => (
            <SessionRow key={worker.key} w={worker} manager={w} multiHost={multiHost} narrow={narrow} quiet={false} inProject={inProject} acts={acts} api={api} />
          ))}
        </ul>
      )}
    </li>
  );
});

/** The Inbox by project or host: the sidebar's blocks in its order (pinned first, then as you arranged them), a block only for sessions it still has. A phone has no sidebar, so this is its list of every session too. */
function Grouped({ windows, allWindows, by, multiHost, narrow, onOpen, below }: { windows: Win[]; allWindows?: Win[]; by: 'host' | 'project'; multiHost: boolean; narrow: boolean; onOpen: Props['onOpen']; /** Under the Needs you cards: the first block isn't the page's first heading. */ below: boolean }) {
  const sections = sidebarSections(windows, by === 'host', useSavedGroups(by === 'host'));
  return (
    <>
      {sections.map((section, i) => (
        <section key={section.id}>
          <h2 className={`section-label ${i === 0 && !below ? 'first' : ''}`} data-flip={`h:${section.id}`}>
            <span className="section-name" title={section.name}>{section.name}</span> <span className="count">{section.windows.length}</span>
          </h2>
          <Rows windows={section.windows} allWindows={allWindows} multiHost={multiHost && by !== 'host'} narrow={narrow} onOpen={onOpen} inProject={by === 'project'} />
        </section>
      ))}
    </>
  );
}
