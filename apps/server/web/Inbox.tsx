import { workingSince } from './activity.ts';
import { memo, type ReactNode, Suspense, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { lazyRetry, loadRetry, quietly } from './hostReach.ts';
import { whenIdle } from './idle.ts';
import { Coded } from './Coded.tsx';
import { DecisionCard } from './DecisionCard.tsx';
import { request } from './api.ts';
import type { OutsideAgents } from './outsideAgents.ts';
import { useLate, withLate } from './ownAnswers.ts';
import { Notices } from './Notices.tsx';
import { partOf } from './part.tsx';
import type { HistoryItem, HostApi, ReviewAlert, SearchHit, State, Win } from './api.ts';
import { nothingOpen, openNext, type Open, type Place } from './openNeeds.ts';
import { COMES_MS, landing, mayAnswer, readable, RESTS, restsUntil, useAskCame, useMayAnswer, useRests, useSettling, yourNextPart } from './askGuard.ts';
import { quiet } from './pressAnswers.ts';
import { useStay, yourDoing } from './stay.ts';
import { answeredHere, answerGiven } from './answersHere.ts';
import { useStill } from './still.ts';
import { AskPanel, AskSummary, DenyOnly, TerminalText } from './AskPanel.tsx';
import { ShortcutHint } from './shortcuts.tsx';
import { Icon } from './icons.tsx';
import { ScmMark, shownPull } from './scm.tsx';
import { FromDevice, HandoffContext } from './Handoff.tsx';
import { age, look } from './agents.ts';
import { AgentLogo, shortModel } from './logos.tsx';
import { toggleFolded, useFoldedGroups, useSavedGroups, useSessionOrder } from './groupOrder.ts';
import { usePullRefresh } from './pull.ts';
import { lastPress } from './pointer.ts';
import { opensElsewhere, sessionLink } from './sessionKeys.ts';
import { inTeam, lastActive, pinsFirst, groupedSections, teamsOf, type Team } from './sessionOrder.ts';
import { SessionMark } from './SessionMark.tsx';
import { projectColor } from './projectColor.ts';
import { handNear, handStays, holdAgain, watchHand } from './handNear.ts';
import { glides, useFlip } from './useFlip.ts';
import { useKeptRoom } from './useKeptRoom.ts';
import { machineName, machineNote } from './machines.ts';
import { QueueCount, StatusMark } from './states.tsx';
import { handPlace } from './place.ts';
import { needsYou, needWords, statusWord, unseen } from './status.ts';
import { behind, cardsOf, counts, doing, long, older, teamLine, useFocusFollows, useLooks, useStanding, useSteadyTaps, type Doing } from './inboxLayout.ts';
import { readAsk } from './askView.ts';
import { sessionLine, snippet, waitsOnYou } from './sessionLine.tsx';
import { SessionActionsContext, sessionItems, sessionSwipes, usePressMenu, type SessionActions } from './PressMenu.tsx';
import { useNow } from './clock.ts';
import { NewButton, SectionLabel } from './PageHead.tsx';
import { Swipe } from './Swipe.tsx';
import { incidentIn, needsBy, reviewIn, saidIn } from './needsPlace.ts';
import { canonicalProjectPath, chosenProject, inboxProjects, inProject, NOT_IN_A_SPACE, placedSpace, projectFolder, projectLabel, storedProject, type InboxProject } from './inboxProject.ts';
import { AhMenu, type MenuAction, type MenuEntry } from './AhMenu.tsx';
import type { SpaceTool } from './SpacePortal.tsx';
import { chiefsInSpace } from './spaceWins.ts';
import { newSpace, plainSpaces, spaceOn, useSpaces } from './spaces.ts';

// After a crash only. Its first line stands there until it's here, once the page has nothing else to do: with its answers it grows, and none under it moves (stay.ts).
const InterruptedCard = partOf(() => import('./InterruptedCard.tsx').then((m) => m.InterruptedCard));
const InterruptedHead = ({ title }: { title: string }) => (
  <article className="card card-needs card-interrupted">
    <div className="card-head">
      <span className="glow"><span className="chip"><Icon name="reload" size={14} /></span></span>
      <span className="card-title" tabIndex={-1}>{title}</span>
    </div>
  </article>
);

// A Space's page and its menu: a large part of the page that only a Space needs. Asked for at once when the Inbox
// opens on one (App.tsx keeps the choice), otherwise as soon as the page has nothing else to do.
type Portal = typeof import('./SpacePortal.tsx');
let portal: Portal | null = null;
const fetchPortal = () => import('./SpacePortal.tsx');
const loadPortal = () => loadRetry(fetchPortal, (m) => !!m?.SpacePortal).then((m) => (portal = m));
try {
  if (localStorage.getItem('ah.inboxProject')) void loadPortal().catch(() => {});
} catch {}
/** Held here, not with Suspense: React keeps a placeholder up for 300 ms, and this is there in a few. */
function usePortal(wanted: boolean): Portal | null {
  const [, arrived] = useState<Portal | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  useEffect(() => {
    if (wanted && !portal) loadPortal().then(arrived, setFailed);
  }, [wanted]);
  if (failed) throw failed;
  return portal;
}
// Dialogs: loaded when one opens, not with the page.
const SpaceSettingsDialog = lazyRetry(() => import('./SpaceDialogs.tsx').then((m) => ({ default: m.SpaceSettingsDialog })));
// Search's results: asked for once the Inbox is up, so the field's first tap doesn't wait on them.
const loadSearch = () => import('./SearchResults.tsx');
const SearchResults = lazyRetry(() => loadSearch().then((m) => ({ default: m.SearchResults })));
// Registrations of outside agents waiting on you: their cards load only where one waits.
const OutsideApprovals = lazyRetry(() => import('./OutsideAgents.tsx').then((m) => ({ default: m.OutsideApprovals })));

export type InboxGroup = 'status' | 'host' | 'project';

type Props = {
  state: State;
  narrow: boolean;
  /** The sidebar is beside the page: it lists every session and has New session, so the Inbox leaves both to it. */
  sidebar: boolean;
  groupBy: InboxGroup;
  setGroupBy: (g: InboxGroup) => void;
  onOpen: (w: Win, reply?: boolean) => void;
  onOpenKey?: (key: string) => void;
  /** Asked now, it says later whether you're still where you are (App.tsx). */
  fromHere?: () => () => boolean;
  /** False once it's known that it didn't get there. */
  onAnswer: (w: Win, answer: 'approve' | 'deny') => void | Promise<boolean>;
  clientFor: (host: string | undefined) => HostApi;
  /** Open New session; in a chosen Space, `where` carries its folder, host and Space Chief context. */
  onNew: (where?: { cwd?: string; host?: string; spaceContext?: { name: string; host: string; chiefs: Win[] }; prompt?: string; noteId?: string }) => void;
  refresh?: (host?: string) => Promise<State | null>;
  hostHome?: (host: string) => string;
  hostStateFor?: (host: string) => State | null | undefined;
  onSettings: () => void;
  /** A note on the Notes page (a Space's, on a phone). */
  onOpenNote?: (id: string, o?: { focus?: boolean }) => void;
  /** Open a stack under review at a layer. */
  onReview?: (stack: string, pr?: number | null) => void;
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

// Whether this device keeps the older sessions open or closed; unset, open where no sidebar lists them.
const QUIET_KEY = 'ah.inbox.quiet';
const quietChoice = () => {
  try {
    return localStorage.getItem(QUIET_KEY);
  } catch {
    return null;
  }
};

/** The home screen: what's blocked on you; then every session in a place that only you change, whatever it does: what's pinned, the Chiefs with their workers, the rest. Or by Space or host. */
export function Inbox({ state: all, project: storedChoice, setProject, narrow, sidebar, groupBy, setGroupBy, onOpen, onOpenKey, fromHere, onAnswer, clientFor, onNew: openNew, refresh, hostHome, hostStateFor, onSettings, onOpenNote, onReview, onResume, onOpenHistory, search, setSearch, focusSearch, touch, onOpenHit, onForget, onFork, onMove, onCancelSearch }: Props) {
  // One Space, when one is chosen from the title: enters that Space's Portal (sessions, Chief of Staff, Space notes, files/artifacts, tasks, memory).
  // An empty plain Space is one too (server/spaces): its host lists it.
  const spaces = useSpaces(all, (h) => clientFor(h));
  // Asked once when the Inbox opens; a host without the registry answers 404 and shows nothing.
  const [outsideAsks, setOutsideAsks] = useState<OutsideAgents | null>(null);
  const outsideBase = clientFor(all.hostname).base;
  useEffect(() => {
    let live = true;
    request<unknown>('GET', `${outsideBase}/api/external/agents`)
      .then(async (body) => {
        const data = (await import('./outsideAgents.ts')).readOutsideAgents(body);
        if (live && data.pending.length) setOutsideAsks(data);
      })
      .catch(() => {});
    return () => { live = false; };
  }, [outsideBase]);
  const [spaceDialog, setSpaceDialog] = useState<'settings' | null>(null);
  // The hosts that say which Space each session is in (`spaces` 3): there a project is never a Space.
  const spaced = new Set(all.hosts.map((h) => h.name).filter((h) => ((hostStateFor?.(h) ?? (h === all.hostname ? all : null))?.features?.spaces ?? 0) >= 3));
  const projects = inboxProjects(all.windows, all.history, plainSpaces(spaces.lists), spaced);
  const chosen = chosenProject(storedChoice, projects);
  const hubSpaces = spaces.lists.find((l) => l.host === all.hostname);
  const chosenSpace = chosen?.name ? spaceOn(spaces.lists, chosen.host, chosen.name) : null;
  const state: State = chosen ? { ...all, windows: all.windows.filter((w) => inProject(w, chosen, spaced)), history: all.history.filter((h) => inProject(h, chosen, spaced)) } : all;
  const chosenLabel = chosen ? projectLabel(chosen, all.hosts.length > 1) : '';
  /** A Space's own Chiefs: on its page each has a card over the lists, whatever the filter shows, and stands in none of them. */
  const carded = (w: Win) => !!chosen?.name && !!chiefsInSpace([w], chosen.name, chosen.host, spaced.has(chosen.host))[0];
  const spaceChiefs = all.windows.filter(carded);
  // What the Space's menu asked of its page (a sheet, a new note, Start Chief), until it's done.
  const [spaceTool, setSpaceTool] = useState<SpaceTool | null>(null);
  const toolFor = chosen?.name ? `${chosen.host}\n${chosen.name}` : '';
  useEffect(() => setSpaceTool(null), [toolFor]);
  const chosenHostState = chosen ? (hostStateFor?.(chosen.host) ?? all) : all;
  const spacePage = usePortal(!!chosen?.name);
  /** The chosen Space, as its page and its menu are told of it. */
  const its = chosen?.name ? { space: chosenSpace, spaceName: chosen.name, host: chosen.host, home: hostHome ? hostHome(chosen.host) : all.home, windows: state.windows, allWindows: all.windows, hostState: chosenHostState } : null;
  const abilities = its && spacePage ? spacePage.spaceAbilities(its) : null;
  const spaceMenu = !its ? null : !spacePage || !abilities ? (
    // Its place is kept until it's here, so nothing in the header moves.
    <span className={narrow ? 'icon-btn round' : 'icon-btn'} aria-hidden />
  ) : (
    <spacePage.SpaceMenu
      {...its}
      abilities={abilities}
      narrow={narrow}
      onTool={setSpaceTool}
      onSettings={chosenSpace ? () => setSpaceDialog('settings') : undefined}
    />
  );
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
  // (in a Space, its own sessions of it).
  const incidents = (all.interruptions?.incidents ?? []).flatMap((i) => incidentIn(i, all, chosen, spaced) ?? []);
  const recent = state.windows.length ? [] : state.history.filter((h) => !h.interrupted && !h.moving).slice(0, 3);
  const multiHost = state.hosts.length > 1;
  // Grouping by host says nothing with one host, so it is only offered with several.
  // A device that chose it then sees its sessions by project, the nearest grouping.
  const groups: InboxGroup[] = multiHost ? ['status', 'host', 'project'] : ['status', 'project'];
  const by = groupBy === 'host' && !multiHost ? 'project' : groupBy;
  // The groups side by side, each in a place of its own: whatever a session does, no other group moves sideways.
  // The page is as wide for them in any state, so its title stands still.
  const wide = useRoomFor(COLUMNS) && !narrow && !chosen;
  const columns = wide && by === 'status' && state.windows.length > 0;
  const waiting = pinsFirst(state.windows.filter((w) => w.status === 'waiting'));
  // In a Space, only what belongs there (needsPlace.ts).
  const reviews = onReview ? (all.review?.alerts ?? []).filter((r) => reviewIn(r, all.hostname, chosen, spaced)) : [];
  // Scheduled workflows waiting on you (server/jobs), on the host you opened.
  const here = (uid?: string) => saidIn(all, uid, chosen, spaced);
  const decisions = (all.jobs?.waiting ?? []).filter((d) => here(d.from?.uid));
  // And those that were over before your answer got there, until you close them: they no longer need you, and don't count.
  const late = useLate();
  // What agents told you (server/notices), on the host you opened too.
  const told = (all.notices?.open ?? []).filter((n) => here(n.from?.uid));
  const notices = told.length ? { count: chosen ? told.length : all.notices!.count, open: told } : null;
  /** To a session on that host, while it runs. */
  const opener = (uid: string) => {
    const w = all.windows.find((x) => x.uid === uid && x.host === state.hostname);
    return w && (() => onOpen(w));
  };
  const cards = reviews.length + decisions.length + incidents.length;
  // (The sessions waiting are counted from the layout below, which may hold a new one back.)
  const rule = useSessionOrder();
  // The filter shows those that work, finished or are held up. One stays there, whatever it does next, until you choose again.
  const [only, setOnly] = useState<Doing | null>(null);
  const kept = useRef(new Set<string>());
  const pick = (what: Doing | null) => {
    if (what === only) return;
    kept.current.clear();
    setOnly(what);
  };
  // A Chief's block has all of its workers, also one from another Space.
  const listed = chosen ? all.windows.filter((w) => state.windows.includes(w) || carded(w) || inTeam(w, [...state.windows, ...spaceChiefs])) : state.windows;
  if (only) for (const w of listed) if (doing(w) === only) kept.current.add(w.key);
  const page = `${chosen?.host}\n${chosen?.name}\n${rule}`;
  const standing = useStanding(only ? listed.filter((w) => kept.current.has(w.key) || carded(w)) : listed, rule, `${page}\n${by}\n${only}`, waiting.map((w) => w.key), cards > 0);
  const { rest } = standing;
  const teams = [...standing.pinned, ...standing.chiefs];
  const [pinned, chiefs] = [standing.pinned, standing.chiefs].map((ts) => ts.filter((t) => !carded(t.w)));
  const asking = standing.cards.flatMap((k) => waiting.filter((w) => w.key === k));
  const looks = useLooks();
  const old = useMemo(() => older(rest), [looks, page, only]);
  // Settled as you come to look; one you do something in meanwhile, from any device, is back at once.
  const isOld = (w: Win) => !only && old.has(w.key) && long(w);
  const [recently, folded] = [rest.filter((w) => !isOld(w)), rest.filter(isOld)];
  const [quietKept, setQuietKept] = useState(quietChoice);
  // A chosen Space's page is about that Space: all of its sessions, open.
  const quietOpen = quietKept ? quietKept === 'open' : !sidebar || !!chosen;
  const toggleQuiet = () => {
    const to = quietOpen ? 'closed' : 'open';
    setQuietKept(to);
    try {
      localStorage.setItem(QUIET_KEY, to);
    } catch {}
  };
  const order = [by, only, asking.map((w) => w.key), teams.map((t) => [t.w.key, t.workers.map((w) => w.key)]), recently.map((w) => w.key), quietOpen, reviews.map((r) => `${r.stackId}:${r.pr}:${r.kind}`).join(',')].join('|');
  const needs = asking.length + cards + (outsideAsks?.pending.length ?? 0);
  // For the menu: how many need you in each Space, also in one you're not looking at.
  const needsThere = needsBy(all, (x) => `${x.host}\n${placedSpace(x, spaced)}`);
  // What needs you, most urgent first: the first two open, each other one line that opens in place.
  const answered = useRef(NOBODY);
  const answers = (key: string, w?: Win) => (out: unknown, asksOn = false) => {
    const mine = (answered.current = { key, at: performance.now(), stays: handStays(key) });
    // Over as soon as the host took it (answersHere.ts).
    const over = w && !asksOn ? answerGiven(w) : () => {};
    const none = () => {
      if (answered.current === mine) answered.current = NOBODY;
      over(false);
    };
    void Promise.resolve(out).then((went) => {
      if (went === false) return none();
      mine.at = performance.now();
      over(true);
    }, none);
  };
  const asks: Need[] = [
    ...incidents.map((i): Need => ({
      key: `interrupted:${i.id}`,
      mark: <Icon name="reload" size={14} />,
      title: i.count === 1 ? 'A session was interrupted' : `${i.count} sessions were interrupted`,
      card: <InterruptedCard incident={i} only={!!chosen} sessions={cutOff.filter((h) => h.interrupted!.incident === i.id).sort((a, b) => Number(b.interrupted!.midTurn) - Number(a.interrupted!.midTurn))} client={answering(clientFor(state.hostname), answers(`interrupted:${i.id}`))} onOpen={(h) => (onOpenHistory ?? onResume)?.(h)} sorry="card card-needs card-interrupted" meanwhile={<InterruptedHead title={i.count === 1 ? 'A session was interrupted' : `${i.count} sessions were interrupted`} />} />,
    })),
    ...asking.map((w): Need => ({
      key: w.key,
      asks: w,
      mark: <SessionMark w={w} />,
      color: look(w.agent).color,
      title: w.title,
      line: snippet(w),
      at: lastActive(w),
      card: <AskCard inSpace={!!chosen} w={w} client={answering(clientFor(w.host), answers(w.key, w), !!w.ask?.dialog && w.ask.dialog.answered + 1 < w.ask.dialog.total)} multiHost={multiHost} narrow={narrow} onOpen={onOpen} onAnswer={(w, a) => answers(w.key, w)(onAnswer(w, a))} />,
    })),
    ...reviews.map((r): Need => ({
      key: `${r.stackId}:${r.pr}:${r.kind}`,
      mark: <Icon name="diff" size={14} />,
      title: r.title,
      line: reviewWords(r).line,
      at: r.at || undefined,
      card: <ReviewCard r={r} onOpen={() => onReview!(r.stackId, r.pr)} />,
    })),
    ...withLate(decisions, late).filter((d) => here(d.from?.uid)).map((d): Need => ({
      key: `decision:${d.runId}`,
      mark: <Icon name="flag" size={14} />,
      title: d.title,
      line: d.from?.title || d.name,
      at: d.askedAt || undefined,
      card: <DecisionCard d={d} client={answering(clientFor(state.hostname), answers(`decision:${d.runId}`))} onOpen={d.from && opener(d.from.uid)} />,
    })),
  ];
  const shown = useRef<string[]>([]);
  const steady = useSteadyOrder(asks, shown);
  const openAsks = useOpenNeeds(steady, chosen ? `${chosen.host}\n${chosen.name}` : '', answered);
  useLayoutEffect(() => void (shown.current = openAsks.shown));
  const room = useKeptRoom(`${chosen?.host}\n${chosen?.name}\n${by}\n${search.open}`);
  const flip = useFlip<HTMLDivElement>(order);
  useStay(flip, '.need-open', '.need-line', glides);
  const taps = useSteadyTaps(flip, [...steady, ...(notices?.open ?? [])].map((n) => ('key' in n ? n.key : n.id)).join(), page);
  const follow = useFocusFollows(flip, order);
  // Pulled down from its top on a phone: every host's sessions, asked again (pull.ts).
  usePullRefresh(flip, () => refresh?.() ?? Promise.resolve());
  // Nothing to say while all is well; a phone has no sidebar to say which machine is away.
  const away = narrow ? all.hosts.filter((h) => !h.online).map((h) => h.name) : [];
  const tagline = [chosen && multiHost ? `On ${chosen.host}` : '', away.length ? `${away.join(', ')} ${away.length === 1 ? 'is' : 'are'} unreachable` : ''].filter(Boolean).join(' · ');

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
                <SessionMark w={{ agent: h.harness, status: 'idle' }} />
                <span className="grow" dir="auto">{h.title}</span>
                <span className="when">
                  {h.project && <><bdi className="of" style={projectColor(h.project)}>{h.project}</bdi> · </>}
                  {age(h.at)}
                </span>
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
  useEffect(() => whenIdle(() => void quietly(loadSearch).catch(() => {})), []);
  useEffect(() => whenIdle(() => void quietly(fetchPortal).then((m) => (portal = m), () => {})), []);
  // "/" finds, as in most lists a power user knows (GitHub, Gmail), unless you are typing.
  useEffect(() => {
    const slash = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [contenteditable="true"], .xterm, dialog')) return;
      e.preventDefault();
      // The field is only there while searching.
      flushSync(() => setSearch({ ...searchRef.current, open: true }));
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
        <input data-unsent="search"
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

  // The heading counts the rows under it: those that do it, and those that stayed though they no longer do.
  const rowsShown = teams.flatMap((t) => [t.w, ...t.workers]).concat(rest).filter((w) => !only || kept.current.has(w.key));
  const showing = rowsShown.filter((w) => doing(w) === only).length;
  const changed = rowsShown.length - showing;
  const title = chosen ? chosen.name || NOT_IN_A_SPACE : 'Inbox';
  const filterButton = useRef<HTMLButtonElement>(null);
  const filter = !!state.windows.length && <Filter button={filterButton} windows={listed} only={only} narrow={narrow} onPick={pick} />;

  return (
    <div className={`page mission-inbox${wide ? ' wide' : ''}`} data-title={title} ref={flip} data-rove={searching ? 'a.row, button.row, button.resume, button.search-hit-head' : '.card-title:is(a, button), button.need-line, a.row, button.team-disclosure, button.quiet-toggle, button.empty-recent-row'}>
      {/* The bar the title settles into (styles.css), with the filter: only the name in it is cut. */}
      {only && !searching && <div className="page-bar"><span dir="auto">{title}</span><b> · {capital(only)}</b></div>}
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
              needs={(p) => (p ? (needsThere.get(`${p.host}\n${p.name}`) ?? 0) : needsYou(all))}
              chosen={chosen}
              multiHost={all.hosts.length > 1}
              narrow={narrow}
              onPick={(p) => setProject(storedProject(p))}
              onNewSpace={hubSpaces ? () => newSpace() : undefined}
              groups={state.windows.length > 0 ? groups : []}
              by={by}
              onGroup={setGroupBy}
            />
          </h1>
          )}
          {narrow && searching ? chosen && <p className="tagline">In {chosenLabel}.</p> : tagline && <p className="tagline">{tagline}</p>}
        </div>
        <div className="page-acts">
        {/* A Space's page has it beside its switch (SpacePortal.tsx). */}
        {!searching && (!chosen?.name || (abilities && !abilities.absPath)) && filter}
        {narrow ? (
          <>
            {spaceMenu}
            <button className="icon-btn round" onClick={onSettings} aria-label="Settings">
              <Icon name="gear" size={18} />
            </button>
            <NewButton round label="New session" onClick={onNew} />
          </>
        ) : (
          <>
            {spaceMenu}
            {/* The sidebar has the one New session, except into the Space chosen here. */}
            {(!sidebar || chosen) && <NewButton label="New session" command="new-session" onClick={onNew} />}
          </>
        )}
        </div>
      </header>
      {/* Outside the title: a dialog there would wear the heading's type. */}
      <Suspense fallback={null}>
      {spaceDialog === 'settings' && chosen && chosenSpace && (
        <SpaceSettingsDialog
          client={clientFor(chosen.host)}
          host={chosen.host}
          space={chosenSpace}
          multiHost={all.hosts.length > 1}
          supportsSpaceContext={(chosenHostState.features?.spaces ?? 0) >= 2}
          extra={all.windows.filter((w) => w.host === chosen.host).map((w) => w.projectPath)}
          onChanged={() => spaces.reload()}
          onClose={() => setSpaceDialog(null)}
          onRenamed={
            (chosenHostState.features?.spaces ?? 0) >= 4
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
      {/* ⌘K, "/" and the sidebar's Search find: the page has a field only once one was asked for. */}
      {searching && searchBar}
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
        const top = pinned.length + chiefs.length > 0;
        const rows = { allWindows: all.windows, multiHost, narrow, onOpen, inProject: chosen ? folders(state.windows) : undefined, open: !!only, mine: standing.mine };
        const sessionContent = (
          <div className={`inbox-lists${columns ? ` columns${top ? ' three' : ''}` : ''}`} {...standing.on} {...taps}>
            {!incidents.length && empty}

            <div className="inbox-col">
            {/* What needs you leads in every grouping, as cards; the rows below leave those sessions out. */}
            {asks.length === 0 && !outsideAsks?.pending.length && columns && <><SectionLabel first flip="h:waiting">Needs you</SectionLabel><p className="inbox-none">Nothing needs you.</p></>}
            {asks.length === 0 && !!outsideAsks?.pending.length && <SectionLabel count={outsideAsks.pending.length} first flip="h:waiting">Needs you</SectionLabel>}
            {asks.length > 0 && (
              <>
                {/* The one count of what needs you (status.ts), as the sidebar, the tab bar and the tab's title have it. */}
                {needs > 0 ? <SectionLabel count={needs} rolls={chosen?.name ?? ''} first flip="h:waiting">Needs you</SectionLabel> : <SectionLabel first flip="h:waiting">No longer needs you</SectionLabel>}
                <NeedsList items={steady} open={openAsks} narrow={narrow} onSettled={follow} />
              </>
            )}
            {outsideAsks && (
              <Suspense fallback={null}>
                <OutsideApprovals base={outsideBase} first={outsideAsks} />
              </Suspense>
            )}
            {notices && <Notices notices={notices} client={clientFor(state.hostname)} first={!asks.length} onOpen={opener} />}
            </div>
            {/* What isn't there isn't lost. */}
            {only && filter && (
              <SectionLabel count={rowsShown.length ? showing : null} also={!!changed && `· ${changed} changed`} rolls={only} first={!asks.length} flip="h:only" action={
                <button type="button" className="btn ghost small" onClick={() => { pick(null); filterButton.current?.focus({ preventScroll: true }); }}>Show all</button>
              }>
                {rowsShown.length ? capital(only) : `Nothing ${only}`}
              </SectionLabel>
            )}
            {!chosen && by !== 'status' ? (
              <Grouped windows={rowsShown} by={by} {...rows} />
            ) : (
              <>
                {top && (
                  <div className="inbox-col">
                    <Cards teams={pinned} {...rows} />
                    {/* No heading over the Chiefs: the badge on the row says it, and a screen reader hears the group. */}
                    {chiefs.length > 0 && (
                      <div className="chiefs-group" role="group" aria-label="Chiefs">
                        <Cards teams={chiefs} {...rows} />
                      </div>
                    )}
                  </div>
                )}
                <div className="inbox-col">
                {!only && rest.length > 0 && <SectionLabel first={!top} flip="h:rest">Sessions</SectionLabel>}
                {recently.length > 0 && <Rows windows={recently} {...rows} />}
                {folded.length > 0 && (
                  <>
                    <button type="button" className="quiet-toggle" aria-expanded={quietOpen} data-flip="h:quiet" data-holds={quietOpen ? undefined : folded.map((w) => w.key).join(' ')} onClick={toggleQuiet}>
                      {behind(folded, 'older')}
                      <Icon name={quietOpen ? 'chevron-down' : 'chevron-right'} size={14} />
                    </button>
                    {quietOpen && <Rows windows={folded} {...rows} />}
                  </>
                )}
                </div>
              </>
            )}
            {incidents.length > 0 && empty}
          </div>
        );
        if (!its) return sessionContent;
        if (!spacePage) return null;
        return (
          <spacePage.SpacePortal
            {...its}
            state={all}
            client={clientFor(its.host)}
            narrow={narrow}
            onOpen={onOpen}
            onOpenKey={(k) => (onOpenKey ? onOpenKey(k) : undefined)}
            fromHere={fromHere}
            onNoteSession={openNew}
            onOpenNote={(id, o) => onOpenNote?.(id, o)}
            tool={spaceTool}
            onTool={setSpaceTool}
            refresh={refresh ?? (async () => null)}
            filter={filter}
            chiefCards={(box) => <Cards teams={teams.filter((t) => carded(t.w))} {...rows} box={box} />}
            holds={standing.on}
          >
            {sessionContent}
          </spacePage.SpacePortal>
        );
      })()}
      <div className="kept-room" ref={room} aria-hidden />
    </div>
  );
}

/**
 * The Inbox's title, and the menu it opens: All Spaces, then every Space with a session or
 * a conversation (and every plain one), then New Space… (docs/spec/17-spaces.md); the shown
 * Space's settings are its own menu's (SpaceMenu). A desktop's drops from the title; a phone's is an action sheet,
 * as its other menus are. Arrows move, Enter picks, Escape closes.
 */
function ProjectMenu({ projects, virtualSpaceKeys, detailOf, needs, chosen, multiHost, narrow, onPick, onNewSpace, groups, by, onGroup }: { projects: InboxProject[]; virtualSpaceKeys: Set<string>; detailOf: (p: InboxProject) => string; /** How many need you there (null: everywhere). */ needs: (p: InboxProject | null) => number; chosen: InboxProject | null; multiHost: boolean; narrow: boolean; onPick: (p: InboxProject | null) => void; onNewSpace?: () => void; /** How all the sessions can be grouped, when they are what's shown. */ groups: InboxGroup[]; by: InboxGroup; onGroup: (g: InboxGroup) => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const item = (p: InboxProject | null): MenuAction => {
    const detail = p?.name ? detailOf(p) : '';
    const label = p ? projectLabel(p, multiHost) : 'All sessions';
    const n = needs(p);
    return {
      id: p ? `${p.host}\n${p.name}` : 'all',
      label,
      checked: p ? !!chosen && p.name === chosen.name && p.host === chosen.host : !chosen,
      labelClassName: 'grow menu-item-text',
      detail: detail || undefined,
      ariaLabel: n ? `${label}, ${needWords(n)}${detail ? `, ${detail}` : ''}` : undefined,
      end: n ? <span className="menu-needs">{n}</span> : undefined,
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
    ...(!chosen && groups.length
      ? [{ section: 'Group by', id: 'group-by', radio: true, items: groups.map((g): MenuAction => ({ id: `by-${g}`, label: g === 'project' ? 'Space' : g === 'host' ? 'Host' : 'None', checked: by === g, labelClassName: 'grow menu-item-text', onAction: () => onGroup(g) })) }]
      : []),
    ...(onNewSpace ? [{ separator: true } as const, { id: 'new-space', label: 'New Space…', onAction: onNewSpace, end: <Icon name="plus" size={15} /> }] : []),
  ];
  return (
    <span className="menu-wrap title-menu">
      <button ref={button} type="button" className={`title-pick ${chosen ? 'chosen' : ''}`} aria-haspopup="menu" aria-expanded={open} title={chosen ? `Showing ${projectLabel(chosen, multiHost)} only` : 'Show one Space, or group by'} onClick={() => setOpen(!open)}>
        {/* A Space's name stands in for "Inbox"; a long one ends in an ellipsis, as an iOS title does. */}
        <span className="title-name" dir="auto">
          {chosen ? chosen.name || NOT_IN_A_SPACE : 'Inbox'}
          <span className="period">.</span>
        </span>
        <Icon name="chevron-down" size={narrow ? 18 : 16} />
      </button>
      <AhMenu label="Show sessions from" trigger={button} open={open} onOpenChange={setOpen} sheet={narrow} align="start" items={items} className="project-menu" />
    </span>
  );
}

/** Groups beside each other need this much, 1240 px at the browser's own text size and more with a larger one; the sidebar is 264 of the window. The third has a place of its own from 105em (site-theme.css). */
const COLUMNS = '77.5em';
function useRoomFor(width: string): boolean {
  const [query] = useState(() => matchMedia(`(min-width: ${width})`));
  return useSyncExternalStore((f) => { query.addEventListener('change', f); return () => query.removeEventListener('change', f); }, () => query.matches);
}

/** One thing that waits on you: as a line (its mark, title, question and time), and as its card. */
type Need = { key: string; /** The session that asks: it can ask again in the same card. */ asks?: Win; mark: React.ReactNode; color?: string; title: string; line?: React.ReactNode; at?: number; card: React.ReactNode };

/** What needs you, in the order it stands: one that comes while you're here goes below, so it never pushes an answer down under your finger.
 *  One you answered keeps its place until the host is done with it: the same request may show again (answersHere.ts). What its session asks next is
 *  a new one, and over an open card (`open`, as last drawn) nothing comes in. */
function useSteadyOrder(items: Need[], open: { current: string[] }): Need[] {
  const was = useRef<Array<{ key: string; asked?: string; here: boolean }>>([]);
  const now = new Map(items.map((n) => [n.key, n]));
  const kept = was.current.filter(({ key, asked, here }, i) => {
    const n = now.get(key);
    return n ? here || (asksOf(n.asks) === asked && !was.current.slice(i).some((x) => open.current.includes(x.key))) : answeredHere(key);
  });
  const order = [...kept, ...items.filter((n) => !kept.some((k) => k.key === n.key))];
  useLayoutEffect(() => {
    was.current = order.map((p) => { const n = now.get(p.key); return n ? { key: n.key, asked: asksOf(n.asks), here: true } : { ...(p as (typeof kept)[number]), here: false }; });
  });
  return order.flatMap((p) => now.get(p.key) ?? []);
}

/** The request you last sent an answer to from its card here, and when. */
type Answered = { current: { key: string; at: number; /** The hand that gave it is still there. */ stays: () => boolean } };
const NOBODY: Answered['current'] = { key: '', at: -Infinity, stays: () => false };
/** The same host, and `sent` told of each answer that goes to it, with how that ends: only an answer that gets there is one, not a press that
 *  opens or ticks something in the card, a step back, nor a question (`step`) with more of them to come. A screen in front of the prompt may ask on (`asksOn`). */
function answering(client: HostApi, sent: (out: Promise<unknown>, asksOn?: boolean) => void, step = false): HostApi {
  const told = <A extends unknown[], R>(send: (...a: A) => Promise<R>, is: (...a: A) => boolean = () => true, asksOn = false) => (...a: A): Promise<R> => {
    const out = send(...a);
    if (is(...a)) sent(out, asksOn);
    return out;
  };
  const { choose, answerGate, answerQuestion, answerQuestions, decideRun, restore, restoreInterrupted, dismissInterrupted } = client;
  return {
    ...client,
    choose: told(choose), answerQuestions: told(answerQuestions), answerQuestion: told(answerQuestion, () => !step), answerGate: told(answerGate, (_, a) => !('back' in a), true),
    decideRun: told(decideRun), restore: told(restore), restoreInterrupted: told(restoreInterrupted), dismissInterrupted: told(dismissInterrupted),
  };
}

/** Which cards are open, and where (openNeeds.ts). `page`: whose requests these are. */
function useOpenNeeds(items: Need[], page: string, answered: Answered) {
  const was = useRef<Open>(null);
  was.current ??= nothingOpen(page);
  // The lines you've pressed that no drawing has opened yet.
  const pressed = useRef<string[]>([]);
  const [, draw] = useReducer((n: number) => n + 1, 0);
  const now = performance.now();
  const taken = pressed.current;
  const { stood } = was.current;
  const near = (line: string) => handNear(document.querySelector(`[data-line="${CSS.escape(line)}"]`));
  // Your hand has gone on to something else: what goes now may have it on its way there, as if it went by itself.
  const { next, lead, after: inPlace, up, yours, second, waits } = openNext(was.current, items, page, { at: now, pressed: taken, answered: answered.current.stays() ? answered.current : NOBODY, yourNextPart, rests: (w) => restsUntil(w, now) > now, near });
  const waiting = waits && waits.key;
  useLayoutEffect(() => {
    if (yours !== null) yourDoing(yours);
    if (yours) holdAgain();
    was.current = next;
    pressed.current = pressed.current.filter((k) => !taken.includes(k));
  });
  // One that opens by itself comes under a finger that was after something else: the card before it, a row, Back.
  // Only on a page you haven't touched since it loaded is there no such finger.
  const drawn = useRef(false);
  const settling = useRef<string | null>(null);
  const settles = useRef<string | null>(null);
  if (lead && (drawn.current || lastPress() > -Infinity)) settling.current = lead;
  if (second && (drawn.current || lastPress() > -Infinity)) settles.current = second;
  const after = useRef({ keys: [] as string[], at: 0 });
  if (inPlace || up.length) after.current = { keys: inPlace ? [lead!] : up, at: now };
  useEffect(() => void (drawn.current = true), []);
  useEffect(watchHand, []);
  const from = waits?.from ?? 0;
  // The line under what's open opens by itself once no hand is near.
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => performance.now() >= from && !near(waiting) && draw(), 250);
    return () => clearInterval(timer);
  }, [waiting, from]);
  const open = (key: string) => {
    pressed.current = [...pressed.current, key];
    draw();
  };
  return { shown: next.shown, settling: [settling.current, settles.current], after: (key: string) => (after.current.keys.includes(key) ? after.current.at : 0), place: next.place, stood, open };
}

/** The open cards that went from over one that's still open, by that one's key: it stays where it is (stay.ts), and the room says whose it was. */
function useGoneOver(items: Need[], shown: string[], place: Place | null) {
  const was = useRef<{ keys: string[]; shown: string[]; titles: Map<string, string>; gone: Map<string, Array<{ key: string; title: string; again?: boolean }>> }>({ keys: [], shown: [], titles: new Map(), gone: new Map() });
  const here = new Set(items.map((n) => n.key));
  const { keys, titles } = was.current;
  const gone = new Map([...was.current.gone].filter(([k]) => shown.includes(k)).map(([k, all]) => [k, all.filter((g) => !here.has(g.key))]));
  for (const [i, key] of keys.entries()) {
    if (here.has(key) || !was.current.shown.includes(key)) continue;
    const next = keys.slice(i + 1).find((k) => here.has(k) && shown.includes(k));
    if (next) gone.set(next, [...(was.current.gone.get(key) ?? []), ...(gone.get(next) ?? []).filter((g) => g.key !== key), { key, title: titles.get(key)! }]);
  }
  if (place?.under && !gone.get(place.key)?.some((g) => g.key === place.under || g.again)) {
    const again = place.under === place.key;
    if (again || !here.has(place.under)) gone.set(place.key, [...(gone.get(place.key) ?? []), { key: again ? `${place.key} again` : place.under, title: place.title!, again }]);
  }
  useLayoutEffect(() => {
    was.current = { keys: items.map((n) => n.key), shown, titles: new Map(items.map((n) => [n.key, n.title])), gone };
  });
  return gone;
}

function NeedsList({ items, open, narrow, onSettled }: { items: Need[]; open: ReturnType<typeof useOpenNeeds>; narrow: boolean; onSettled: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const gone = useGoneOver(items, open.shown, open.place);
  // Opened by you: the keyboard goes on to the card's title, where its line was. Never to an answer: Enter pressed twice would give it.
  useLayoutEffect(() => {
    if (picked) box.current?.querySelector<HTMLElement>(`[data-need="${CSS.escape(picked)}"] .card-title`)?.focus({ preventScroll: true });
    setPicked(null);
  }, [picked]);
  return (
    <div className="cards requests" ref={box}>
      {items.map((n) =>
        open.shown.includes(n.key) ? (
          <OpenNeed key={n.key} id={n.key} asks={n.asks} settle={open.settling.includes(n.key)} narrow={narrow} after={open.after(n.key)} place={open.place?.key === n.key ? open.place : null} before={open.stood.get(n.key)} onSettled={onSettled}>
            {!!gone.get(n.key)?.length && (
              <div className="need-gone">
                {gone.get(n.key)!.map((g) => (
                  <p key={g.key}>
                    <bdi><Coded text={g.title} /></bdi>
                    <span>· {g.again ? 'asks something else now' : 'no longer needs you'}</span>
                  </p>
                ))}
              </div>
            )}
            {n.card}
          </OpenNeed>
        ) : (
          <button
            key={n.key}
            type="button"
            className="need-line"
            data-line={n.key}
            data-flip={n.key}
            aria-expanded={false}
            style={n.color ? ({ '--agent': n.color } as React.CSSProperties) : undefined}
            onClick={() => {
              open.open(n.key);
              setPicked(n.key);
            }}
          >
            {n.asks ? n.mark : <span className="chip">{n.mark}</span>}
            <span className="need-title" dir="auto"><Coded text={n.title} /></span>
            {n.line && <span className="need-ask" dir="auto">{n.line}</span>}
            <span className="card-age">{n.at ? age(n.at) : ''}</span>
          </button>
        ),
      )}
    </div>
  );
}

/** Which request it is, and which part of it, for what goes by that (stay.ts). */
const asksOf = (w?: Win) => (w?.ask ? `${w.askId ?? ''} ${w.ask.dialog?.answered ?? ''}` : undefined);

/** An open request. Whatever it asks (a prompt, a go-ahead, an interrupted session), only a press made since you could read it counts (askGuard.ts). */
function OpenNeed({ id, asks, settle, narrow, after, place, before, onSettled, children }: { id: string; asks?: Win; settle: boolean; narrow: boolean; /** When it came up into the place of one you've just answered. */ after: number; /** Where it opened, if not at the top. */ place: Place | null; /** What it asked when its card last stood here. */ before?: Win; onSettled: () => void; children: React.ReactNode }) {
  const [opened] = useState(() => performance.now());
  const { asked, held, long, part, used } = useSettling(asks, settle, before, after);
  const came = useAskCame(asks);
  // Opened by itself over a phone's rows: no finger or click for a while yet, but for the next part
  // of what you were answering. Keys go by `held`.
  const [comes, setComes] = useState(settle && narrow && !part);
  useEffect(() => {
    if (comes) setTimeout(setComes, COMES_MS, false);
  }, [comes]);
  const box = useRef<HTMLDivElement>(null);
  useStill(box, asks);
  // Its title keeps the lines it has as it opens: one that gets longer moves nothing under it.
  useLayoutEffect(() => {
    const title = box.current!.querySelector<HTMLElement>('.card-title')!;
    const fit = () => {
      title?.style.removeProperty('--lines');
      title?.style.setProperty('--lines', `${Math.round(title.offsetHeight / parseFloat(getComputedStyle(title).lineHeight))}`);
    };
    fit();
    addEventListener('resize', fit);
    return () => removeEventListener('resize', fit);
  }, []);
  const landed = useRef(-Infinity);
  const waited = useRef(false);
  useEffect(() => {
    if (waited.current && !held) onSettled();
    waited.current = held;
  }, [held, onSettled]);
  return (
    <div
      className="need-open"
      ref={box}
      data-need={id}
      data-asks={asksOf(asks)}
      data-in-place={place ? `${place.n} ${place.line ? 'line' : 'under'} ${place.under ?? place.key}` : undefined}
      data-after={after || long || undefined}
      inert={held || undefined}
      style={comes ? { pointerEvents: 'none' } : undefined}
      onFocusCapture={() => void (landed.current = landing())}
      onKeyDownCapture={used}
      onClickCapture={(e) => {
        // A link opens its page, and is no press on the request.
        if (!(e.target as Element).closest('a[href]')) used();
        const [at, rest] = came();
        if (readable(Math.max(opened, at), rest) && mayAnswer(Math.max(opened, asked), landed.current)) return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {children}
    </div>
  );
}

function AskCard({ w, inSpace, client, multiHost, narrow, onOpen, onAnswer }: { w: Win; /** On its Space's own page, which already says it. */ inSpace: boolean; client: HostApi; multiHost: boolean; narrow: boolean; onOpen: Props['onOpen']; onAnswer: Props['onAnswer'] }) {
  const may = useMayAnswer(w);
  const rests = useRests(w);
  const { color, name } = look(w.agent);
  const agent = [name, shortModel(w.model)].filter(Boolean).join(' ');
  const ask = w.ask;
  // Answerable right here: the agent's questions, the rows of its picker, or the
  // screen in front of its prompt (its link, code and box).
  const inline = !!ask && ((ask.kind === 'choice' && (!!ask.questions?.length || !!ask.dialog)) || !!ask.options?.length || !!ask.gate);
  const form = ask?.kind === 'choice' && inline;
  const inTerminal = () => {
    handPlace(w.key, { view: 'terminal' });
    onOpen(w);
  };
  return (
    <article
      className={`card card-needs${ask ? ' asks' : ''}`}
      data-flip={w.key}
      style={{ '--agent': color } as React.CSSProperties}
      onKeyDown={(e) => {
        // The keys drawn on the choices answer from anywhere on the card, the title
        // included (where ↓ lands), not only once Tab has reached the choices.
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || !/^[1-9]$/.test(e.key) || quiet(e.target)) return;
        if ((e.target as HTMLElement).closest('.ask-options, input, textarea, [contenteditable="true"]')) return;
        const option = e.currentTarget.querySelectorAll<HTMLButtonElement>('.ask-options .ask-option')[Number(e.key) - 1];
        if (!option || option.getAttribute('aria-disabled') === 'true') return;
        e.preventDefault();
        // Too early to have been read: nothing shows for it, the keyboard stays where it was.
        if (!may()) return;
        option.focus();
        option.click();
      }}
    >
      <div className="card-head">
        {/* The mark says which agent it is; its name and model are in the tooltip, and read aloud. */}
        <span className="glow" title={agent || undefined}>
          <SessionMark w={w} />
          {agent && <span className="sr-only">{agent}</span>}
        </span>
        <a
          className="card-title"
          href={sessionLink(w.key, location.origin)}
          draggable={false}
          onClick={(e) => {
            if (opensElsewhere(e)) return;
            e.preventDefault();
            onOpen(w);
          }}
        >
          <bdi>{w.title}</bdi>
        </a>
        <FromDevice session={w.key} words={!narrow} />
        <span className="meta card-from of" style={projectColor(w.project)}>{inSpace ? [machineNote(w, multiHost), w.project].filter(Boolean).join(' · ') : where(w, machineNote(w, multiHost))}</span>
        <span className="card-age">{age(lastActive(w))}</span>
      </div>
      {/* The same summary the session shows: what it wants, the command or the question, the screen on request. */}
      {ask && !form && <AskSummary w={w} />}
      {inline && <AskPanel w={w} client={client} onAnswer={onAnswer} compact guarded onUseTerminal={w.denies ? inTerminal : undefined} />}
      {!inline && w.denies && <DenyOnly w={w} may={may} onDeny={() => onAnswer(w, 'deny')} onTerminal={inTerminal} />}
      {!inline && !w.denies && (
        <div className="card-foot">
          {w.answerable ? (
            <>
              <button className="btn primary" {...(rests && RESTS)} onClick={() => may() && onAnswer(w, 'approve')}>
                Approve
              </button>
              <button className="btn" {...(rests && RESTS)} onClick={() => may() && onAnswer(w, 'deny')}>
                Deny
              </button>
            </>
          ) : (
            <button className="btn primary" data-harmless onClick={() => onOpen(w, true)}>
              Reply
            </button>
          )}
        </div>
      )}
      {ask && !form && !narrow && <TerminalText w={w} />}
    </article>
  );
}

const REVIEW_KIND = {
  rereview: { line: 'Updated since your review', action: 'Re-review' },
  nopush: { line: 'The agent finished without pushing', action: 'Open' },
  restack: { line: 'Needs a restack after a merge', action: 'Open' },
  ready: { line: 'Reviewed, checks pass, next in line', action: 'Merge…' },
} as const;
const reviewWords = (r: ReviewAlert) => (r.firstReview ? { line: "Pushed fixes · you haven't reviewed this layer yet", action: 'Review' } : REVIEW_KIND[r.kind]);

/** A layer of a stack under review that's waiting on you (server/review). */
function ReviewCard({ r, onOpen }: { r: ReviewAlert; onOpen: () => void }) {
  const k = reviewWords(r);
  return (
    <article className="card card-needs card-review" data-flip={`${r.stackId}:${r.pr}:${r.kind}`}>
      <div className="card-head">
        <span className="glow">
          <span className="chip">
            <Icon name="diff" size={14} />
          </span>
        </span>
        <button className="card-title" data-harmless onClick={onOpen}>
          {r.role ? `${r.role} · ` : ''}
          <bdi>{r.title}</bdi>
        </button>
        <span className="meta card-from">
          {r.stackTitle !== r.title && <><bdi>{r.stackTitle}</bdi> · </>}#{r.pr}
        </span>
        <span className="card-age">{r.at ? age(r.at) : ''}</span>
      </div>
      <div className="card-kind">{k.line}</div>
      <div className="card-foot">
        <button className="btn primary" data-harmless onClick={onOpen}>
          {k.action}
        </button>
      </div>
    </article>
  );
}

const capital = (d: Doing | null) => (d ? d[0].toUpperCase() + d.slice(1) : 'All');

/** Which sessions the lists show: all, or only those that work, finished or are held up. One button, filled while it's on. */
function Filter({ button, windows, only, narrow, onPick }: { button: React.RefObject<HTMLButtonElement | null>; windows: Win[]; only: Doing | null; narrow: boolean; onPick: (d: Doing | null) => void }) {
  const [open, setOpen] = useState(false);
  const says = 'Filter sessions';
  const items = [[null, null] as const, ...counts(windows)].map(([d, n]): MenuAction => ({ id: capital(d), label: capital(d), checked: d === only, disabled: n === 0 && d !== only, end: d && <span className="menu-value">{n}</span>, onAction: () => onPick(d) }));
  return (
    <span className="menu-wrap">
      <button ref={button} type="button" className="icon-btn round filter-btn" data-on={only} aria-haspopup="menu" aria-expanded={open} aria-label={`${says}: ${capital(only)}`} title={says} onClick={() => setOpen(!open)}>
        <Icon name="filter" size={18} />
      </button>
      <AhMenu label={says} trigger={button} open={open} onOpenChange={setOpen} sheet={narrow} align="end" items={[{ section: '', id: says, label: says, radio: true, items }]} />
    </span>
  );
}

/** The folders a Space's sessions are in: one, which each of its rows would say, or several. */
type Folders = 'one' | 'several';
const folders = (ws: Win[]): Folders => (ws.every((w) => w.project === ws[0].project) ? 'one' : 'several');

type RowsProps = { allWindows?: Win[]; multiHost: boolean; narrow: boolean; onOpen: Props['onOpen']; inProject?: Folders; open?: boolean; mine?: () => void; box?: ChiefBox };
/** What a Chief's card on its Space's page has besides its row and its workers: its message box between them, and what stands under all. */
export type ChiefBox = (w: Win) => [ReactNode, ReactNode];
/** `teams`: sessions with those that stand under them. `inProject`: the rows sit under their Space's heading, so they only show their repo folders, and only where these differ. `open`: every Chief's workers show. `mine`: you did something to one of them; these are the Inbox's own lists, with the cards over them. */
export function Rows({ windows = [], teams = windows.map((w) => ({ w, workers: NONE })), allWindows = windows, multiHost, narrow, onOpen, inProject, open, mine, box }: RowsProps & { windows?: Win[]; teams?: Team[] }) {
  // A finger held on a row: its menu, as iOS lists open one (PressMenu.tsx).
  const actions = useContext(SessionActionsContext);
  const { bind, menu } = usePressMenu();
  // Closed until you open them, and then as you left them on this device.
  const kept = useFoldedGroups();
  // The rows are memoized: what they call reaches the latest props through here, so a state
  // patch draws the row it changed, not every row (each new handler would draw them all).
  const latest = useRef({ onOpen, actions, bind, mine });
  latest.current = { onOpen, actions, bind, mine };
  const api = useMemo<RowApi>(
    () => ({
      open: (w) => latest.current.onOpen(w),
      bind: (items, w) => latest.current.bind(items, w),
      actions: {
        open: (w) => latest.current.actions?.open(w),
        pin: (w) => (latest.current.mine?.(), latest.current.actions?.pin(w)),
        fork: (w) => latest.current.actions?.fork(w),
        kill: (w) => (latest.current.mine?.(), latest.current.actions?.kill(w)),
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
      {teams.map(({ w, workers }) => {
        const chief = w.chief ?? w.supervision?.managedBy;
        const shown = open || kept.has(`team:${w.key}`);
        return <SessionRow key={w.key} w={w} workers={workers} team={workers.length && !open ? teamLine(workers, shown) : ''} open={shown} asked={!!mine} manager={(chief && allWindows.find((x) => x.host === w.host && x.uid === chief)) || null} multiHost={multiHost} narrow={narrow} inProject={inProject} acts={!!actions} api={api} box={box} />;
      })}
    </ul>
  );
}
const NONE: Win[] = [];
/** The same in cards: a Chief with its workers is one of its own. */
const Cards = ({ teams, ...rows }: RowsProps & { teams: Team[] }) => cardsOf(teams).map((card) => <Rows key={card[0].w.key} teams={card} {...rows} />);

type RowApi = { open: (w: Win) => void; bind: ReturnType<typeof usePressMenu>['bind']; actions: SessionActions };

/** One session in the Inbox: drawn again when it changed, or when its age's clock moves. Always as high, whatever it does. `workers`: those in its block, `team` the line that counts them, `open` shows them; `under`: it's one of them. `asked`: what it asks is on its card over the list. */
const SessionRow = memo(function SessionRow({ w, workers, team, open, under, asked, manager, multiHost, narrow, inProject, acts, api, box }: { w: Win; workers: Win[]; team?: string; open?: boolean; under?: boolean; asked: boolean; manager: Win | null; multiHost: boolean; narrow: boolean; inProject: Folders | undefined; acts: boolean; api: RowApi; box?: ChiefBox }) {
  const now = useNow();
  const { color } = look(w.agent);
  const place = inProject
    ? [machineName(w, multiHost), inProject === 'several' && w.space && w.space !== w.project ? w.project : null].filter(Boolean).join(' · ')
    : where(w, machineName(w, multiHost));
  const since = workingSince(w);
  // A working session's mark has its time (StatusMark); any other says when it was last active.
  const time = since ? null : age(lastActive(w), now);
  // What its line says already isn't said again by a mark.
  const word = statusWord(w);
  const says = asked && word === 'needs you' ? 'asks' : word === 'limited' && !w.draft?.text.trim() ? 'held' : since ? 'doing' : undefined;
  const mark = says === 'asks' || says === 'held' ? null : <StatusMark w={w} />;
  const handoff = useContext(HandoffContext);
  // What it last said, asks, or has waiting in its box (sessionLine.tsx).
  const said = says === 'asks' ? (w.ask && !w.ask.gate ? readAsk(w.ask, w.detail, w.agent).kind : 'Waiting for you') : sessionLine(box ? { ...w, draft: null } : w);
  const [write, more] = box?.(w) ?? [];
  // Said by class: a :has() in the stylesheet would have a whole conversation styled again at its first letter.
  const signs = w.queued > 0 || !!shownPull(w.scm);
  const worker = (x: Win) => <SessionRow key={x.key} w={x} workers={NONE} under asked={asked} manager={w} multiHost={multiHost} narrow={narrow} inProject={inProject} acts={acts} api={api} />;
  const bare = !signs && !w.pinned && (!!since || !mark || word === 'idle');
  return (
    <li className="session-entry" data-flip={`row:${w.key}`}>
      <Swipe actions={acts ? sessionSwipes(w, api.actions) : []}>
        {/* A link to the session: a click opens it here, ⌘/Ctrl or a middle click in a new tab (NAV-11). */}
        <a
          href={sessionLink(w.key, location.origin)}
          onAuxClick={(e) => void opensElsewhere(e)}
          draggable={false}
          className={`row session-entry-link${unseen(w) ? ' unseen' : ''}${w.runsOn?.online === false ? ' away' : ''}${signs ? ' signs' : bare ? ' bare' : ''}`}
          style={{ '--agent': color } as React.CSSProperties}
          onClick={(e) => {
            if (opensElsewhere(e)) return;
            e.preventDefault();
            api.open(w);
          }}
          {...(acts ? api.bind(() => sessionItems(w, api.actions, handoff), narrow && w) : {})}
        >
          <SessionMark w={w} />
          <span className="stack">
            <span className="name" dir="auto">
              {w.title}
              {w.supervision?.role === 'chief' && <span className="chief-badge">Chief</span>}
            </span>
            <span className="sub">
              <FromDevice session={w.key} words />
              {manager && !under && <>Under <bdi>{manager.title || manager.name}</bdi> · </>}
              {place && <bdi className="of" style={projectColor(w.project)} title={place}>{place}</bdi>}
              {said && <>{place ? ' · ' : ''}<span className={says}>{said}</span></>}
            </span>
          </span>
          <span className="when">
            <span className="marks">
              <QueueCount count={w.queued} />
              <ScmMark scm={w.scm} />
              {!since && mark}
              {w.pinned && <span className="pin-mark" role="img" aria-label="Pinned" title="Pinned"><Icon name="pin" size={12} /></span>}
            </span>
            {since ? mark : time && <span className="age">{time}</span>}
          </span>
        </a>
      </Swipe>
      {write}
      {team && (
        <button type="button" className="team-disclosure" aria-expanded={open} data-holds={open ? undefined : workers.map((x) => x.key).join(' ')} onClick={() => toggleFolded(`team:${w.key}`)}>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} />
          {team}
        </button>
      )}
      {open && workers.length > 0 && <ul className="rows team-rows">{workers.map(worker)}</ul>}
      {more}
    </li>
  );
});

/** The Inbox by project or host: the sidebar's blocks in its order, in each what's pinned, its Chiefs with their workers, and the rest. A phone has no sidebar, so this is its list of every session too. */
function Grouped({ windows, by, ...rows }: RowsProps & { windows: Win[]; by: 'host' | 'project' }) {
  const rule = useSessionOrder();
  const sections = groupedSections(windows, by === 'host', useSavedGroups(by === 'host'), 'project', [], rule);
  return (
    <>
      {sections.map((section, i) => (
        <section key={section.id}>
          <h2 className={`section-label ${i === 0 ? 'first' : ''}`} data-flip={`h:${section.id}`}>
            <span className="section-name" dir="auto" title={section.name}>{section.name}</span> <span className="count">{section.windows.length}</span>
          </h2>
          <Cards {...rows} teams={teamsOf(section.windows)} multiHost={rows.multiHost && by !== 'host'} inProject={by === 'project' ? folders(section.windows) : undefined} />
        </section>
      ))}
    </>
  );
}
