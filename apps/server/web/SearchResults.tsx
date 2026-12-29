import { useCallback, useEffect, useRef, useState } from 'react';
import { AhMenu, type MenuEntry } from './AhMenu.tsx';
import { Icon } from './icons.tsx';
import { AfterABeat, EmptyState } from './loadingStates.tsx';
import { age } from './agents.ts';
import { noteTitle } from './notes.ts';
import { useNotes } from './useNotes.ts';
import { filterLive, filterPast, filtersOn as countOn, keepFilters, keptFilters, NO_FILTERS, rangeOf, searchNotes, SINCE, STATUS_PICKS, statusLabel, type SearchFilters } from './searchFilter.ts';
import type { HistoryItem, HostApi, SearchHit, SearchResponse, State, Win } from './api.ts';
import { AgentLogo } from './logos.tsx';
import { Highlighted } from './Switcher.tsx';
import { errorText } from './errors.ts';
import { dayYear } from './dates.ts';
import { look } from './agents.ts';
import { closeness } from './fuzzy.ts';
import { Rows } from './Inbox.tsx';
import { HistoryRows } from './HistoryRows.tsx';
import type { InboxProject } from './inboxProject.ts';
import { lastActive } from './sessionOrder.ts';
import { ReadFailed } from './review/ReadFailed.tsx';

/** How soon a search is asked again while the index is being brought up to date. */
const AGAIN = 2000;

/** Every word typed is somewhere in the row: its title, project, agent, model, host or folder. */
const matches = (words: string[], fields: (string | null | undefined)[]) => {
  const hay = fields.join(' ').toLowerCase();
  return words.every((w) => hay.includes(w));
};

// Search lives in the Inbox: while its field is in use, the Inbox shows this instead
// of its sections. With nothing typed it lists every session and conversation, the
// ended ones too (History), live sessions first; typing filters both lists at once,
// here in the page. From two letters on, it also searches what was said (issue #9),
// the thorough path behind Cmd-K's "See all results": one call to the hub's
// /api/search/all fans out to every host; results are grouped per session by the
// server, paginated here. Chips narrow both (searchFilter.ts): where the sessions stand (the
// lists alone), where the words are and who said them (what was said alone), since when and on
// which host (both), always in sight, a phone's too, as the app's are (#213).
export function SearchResults({
  query,
  project,
  client,
  onOpenHit,
  state,
  narrow,
  touch,
  onOpen,
  onResume,
  onForget,
  onFork,
  onMove,
  onOpenNote,
}: {
  query: string;
  /** The Inbox's chosen project: what was said is searched in it only (the lists come filtered). */
  project?: InboxProject | null;
  client: HostApi;
  onOpenHit: (host: string, hit: SearchHit, target?: number) => void;
  state: State;
  narrow: boolean;
  touch: boolean;
  onOpen: (w: Win) => void;
  onResume: (h: HistoryItem) => void;
  onForget: (h: HistoryItem) => void;
  onFork?: (h: HistoryItem) => void;
  onMove?: (h: HistoryItem) => void;
  /** Opens one of this device's notes; absent where the host keeps none (no Notes section then). */
  onOpenNote?: (id: string) => void;
}) {
  const [filters, setFilters] = useState<SearchFilters>(keptFilters);
  const { scope, role, since, from, to, host } = filters;
  const set = (f: Partial<SearchFilters>) =>
    setFilters((was) => {
      const next = { ...was, ...f };
      keepFilters(next);
      return next;
    });
  const [resp, setResp] = useState<SearchResponse | null>(null);
  const [extra, setExtra] = useState<SearchHit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const runId = useRef(0);
  /** The search under way: the host stops one nobody waits for. */
  const asked = useRef<AbortController | null>(null);
  const more = useRef(false);
  more.current = extra.length > 0;
  const filtersOn = countOn(filters);

  const queryText = query.trim();
  const run = useCallback(
    /** `quietly`: asked again by the page itself, so nothing shows that it does. */
    async (offset: number, quietly = false) => {
      const id = ++runId.current;
      asked.current?.abort();
      const { signal } = (asked.current = new AbortController());
      if (queryText.length < 2) {
        setBusy(false);
        setResp(null);
        setExtra([]);
        return;
      }
      if (!quietly) {
        setBusy(true);
        setError(null);
      }
      const range = rangeOf({ since, from, to });
      try {
        const out = await client.search(
          { q: queryText, ...(project ? { project: project.name, host: project.host } : host ? { host } : {}), ...(scope !== 'all' ? { scope } : {}), ...(role ? { role } : {}), limit: 20, offset, ...(range.from !== null ? { from: range.from } : {}), ...(range.to !== null ? { to: range.to } : {}) },
          true,
          signal,
        );
        if (runId.current !== id) return;
        if (quietly && more.current) {
          // More was loaded below: what's there stays, and only the note goes.
          setResp((was) => was && { ...was, building: out.building });
        } else if (offset === 0) {
          setResp(out);
          setExtra([]);
        } else {
          setExtra((prev) => [...prev, ...out.results]);
        }
      } catch (e) {
        if (runId.current !== id) return;
        if (quietly) setResp((was) => was && { ...was });
        else setError(errorText(e));
      } finally {
        if (runId.current === id) setBusy(false);
      }
    },
    [client, queryText, scope, role, since, from, to, host, project?.name, project?.host],
  );

  useEffect(() => {
    const t = setTimeout(() => void run(0), 300);
    return () => { clearTimeout(t); runId.current++; asked.current?.abort(); };
  }, [run]);

  // The index was being brought up to date when it answered: asked again until it's whole, or the note would stay.
  useEffect(() => {
    if (!resp?.building || busy) return;
    const t = setTimeout(() => void run(0, true), AGAIN);
    return () => clearTimeout(t);
  }, [resp, busy, run]);

  const multiHost = state.hosts.length > 1;
  const words = queryText.toLowerCase().split(/\s+/).filter(Boolean);
  // A chosen project is on its own host already.
  const applied = project ? { ...filters, host: null } : filters;
  const live = filterLive(state.windows, applied)
    .filter((w) => !words.length || matches(words, [w.title, w.project, w.agent, look(w.agent).name, w.model, w.host, w.runsOn?.name, w.cwd, w.branch]))
    // With the words in its name first; the rest have them in the project, folder, branch ….
    .sort((a, b) => closeness(queryText, b.title, '') - closeness(queryText, a.title, '') || lastActive(b) - lastActive(a));
  const past = filterPast(state.history, applied).filter((h) => !words.length || matches(words, [h.title, h.project, h.harness, h.model, h.host, h.runsOn?.name, h.cwd]));
  // This device's notes, by their words (found offline too); after the live sessions, as the app has them.
  const book = useNotes();
  const notes = onOpenNote ? searchNotes(book.list(), queryText) : [];
  const content = queryText.length >= 2;
  const hits = content ? [...(resp?.results ?? []), ...extra] : [];
  const loaded = (resp?.results.length ?? 0) + extra.length;
  const nothingYet = !state.windows.length && !state.history.length;
  // The chips left no session (nothing interrupted, say), whatever was typed.
  const chipsLeftNone = filtersOn > 0 && !nothingYet && !live.length && !past.length && !notes.length;
  // Nothing in either list, and nothing said either (or too short a query to look).
  const noMatches = !chipsLeftNone && !!words.length && !live.length && !past.length && !notes.length && (!content || (!!resp && !busy && !error && !hits.length));
  // Why there may be more than what's shown: right under "No matches", which it can be the reason for, else above what was found.
  const untold = !resp || !content ? [] : [
    ...(resp.enabled ? [] : ['Content search is off. Turn it on in Settings → Search.']),
    ...(resp.building ? ['Indexing conversations; results may still be partial…'] : []),
    ...resp.notes.map((n) => `${n.host}: ${n.error}; its results are missing.`),
  ];

  const chips = (
    <div className="search-chips" role="group" aria-label="Filters">
      <FilterChip
        title="Status"
        label={statusLabel(filters.statuses)}
        on={filters.statuses.length > 0}
        sheet={narrow}
        items={[
          { id: 'any', label: 'Any status', onAction: () => set({ statuses: [] }), keepOpen: true },
          { separator: true },
          ...STATUS_PICKS.map(([s, label]) => ({
            id: s,
            label,
            checked: filters.statuses.includes(s),
            keepOpen: true,
            onAction: () => setFilters((was) => {
              const next = { ...was, statuses: was.statuses.includes(s) ? was.statuses.filter((x) => x !== s) : [...was.statuses, s] };
              keepFilters(next);
              return next;
            }),
          })),
        ]}
      />
      <FilterChip
        title="Look in"
        label={scope === 'transcripts' ? 'Conversations' : scope === 'chats' ? 'Side chats' : 'Everything'}
        on={scope !== 'all'}
        sheet={narrow}
        items={[{ section: '', id: 'scope', label: 'Look in', radio: true, items: ([['all', 'Everything'], ['transcripts', 'Conversations'], ['chats', 'Side chats']] as const).map(([v, label]) => ({ id: v, label, checked: scope === v, onAction: () => set({ scope: v }) })) }]}
      />
      <FilterChip
        title="Who said it"
        label={role === 'user' ? 'You' : role === 'agent' ? 'The agent' : 'Anyone'}
        on={!!role}
        sheet={narrow}
        items={[{ section: '', id: 'role', label: 'Who said it', radio: true, items: ([['', 'Anyone'], ['user', 'You'], ['agent', 'The agent']] as const).map(([v, label]) => ({ id: v || 'anyone', label, checked: role === v, onAction: () => set({ role: v }) })) }]}
      />
      <FilterChip
        title="When"
        label={since === 'custom' ? (from || to ? `${from || '…'} – ${to || '…'}` : 'Custom range') : SINCE.find(([v]) => v === since)![1]}
        on={since !== 'any'}
        sheet={narrow}
        items={[
          {
            section: '',
            id: 'since',
            label: 'When',
            radio: true,
            // The app's presets, then the exact days the web's date fields always allowed.
            items: [...SINCE.map(([v, label]) => ({ id: v, label, checked: since === v, onAction: () => set({ since: v }) })), { id: 'custom', label: 'Custom range…', checked: since === 'custom', onAction: () => set({ since: 'custom' }) }],
          },
        ]}
      />
      {multiHost && !project && (
        <FilterChip
          title="Host"
          label={host ?? 'Every host'}
          on={!!host}
          sheet={narrow}
          items={[{ section: '', id: 'host', label: 'Host', radio: true, items: [{ id: '*', label: 'Every host', checked: !host, onAction: () => set({ host: null }) }, ...state.hosts.map((h) => ({ id: h.name, label: h.name, checked: host === h.name, onAction: () => set({ host: h.name }) }))] }]}
        />
      )}
      {/* A new query on its way while the last one's answers still show. */}
      {busy && (
        <AfterABeat ms={250}>
          <span className="spinner search-busy" role="status" aria-label="Searching" />
        </AfterABeat>
      )}
    </div>
  );

  return (
    <div className="search-mode">
      {!nothingYet && chips}
      {since === 'custom' && (
        <div className="search-range">
          <label className="field">
            <span>From</span>
            <input type="date" data-unsent="search" value={from} max={to || undefined} onChange={(e) => set({ from: e.target.value })} />
          </label>
          <label className="field">
            <span>To</span>
            <input type="date" data-unsent="search" value={to} min={from || undefined} onChange={(e) => set({ to: e.target.value })} />
          </label>
        </div>
      )}
      {chipsLeftNone && (
        <EmptyState
          icon="search"
          title="No matching sessions"
          detail="No session or past conversation is in what the chips ask for."
          action={
            <button className="btn" onClick={() => { setFilters(NO_FILTERS); keepFilters(NO_FILTERS); }}>
              Clear filters
            </button>
          }
        />
      )}
      {nothingYet && (
        <div className="empty-state">
          <p className="empty-title">No sessions or past conversations yet.</p>
          <p className="hint">When a session ends, its conversation waits here to be resumed.</p>
        </div>
      )}
      {noMatches && (
        <div className="empty-state no-matches">
          <p>{content && resp?.notes.length ? 'No matches on the machines searched.' : 'No matches.'}</p>
          {untold.map((why) => <p key={why} className="hint">{why}</p>)}
        </div>
      )}

      <div className="search-lists">
        {live.length > 0 && (
          <section>
            <h2 className="section-label first">
              Sessions <span className="count">{live.length}</span>
            </h2>
            <Rows windows={live} multiHost={multiHost} narrow={narrow} onOpen={onOpen} />
          </section>
        )}
        {notes.length > 0 && (
          <section>
            <h2 className={`section-label ${live.length ? '' : 'first'}`}>
              Notes <span className="count">{notes.length}</span>
            </h2>
            <ul className="rows">
              {notes.map((n) => (
                <li key={n.id}>
                  <button className="row note-row" onClick={() => onOpenNote?.(n.id)}>
                    <Icon name="note" size={16} />
                    <span className="stack grow">
                      <span className="name">{noteTitle(n)}</span>
                      <span className="sub">{[n.project?.path.split('/').pop(), age(n.updatedAt) === 'now' ? 'just now' : `${age(n.updatedAt)} ago`].filter(Boolean).join(' · ')}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {past.length > 0 && (
          <section>
            <h2 className={`section-label ${live.length || notes.length ? '' : 'first'}`}>
              History <span className="count">{past.length}</span>
            </h2>
            <HistoryRows
              items={past}
              multiHost={multiHost}
              canMoveAnywhere={state.hosts.filter((x) => x.online).length > 1}
              onResume={onResume}
              onForget={onForget}
              onFork={onFork}
              onMove={onMove}
              touch={touch}
              narrow={narrow}
            />
          </section>
        )}
      </div>

      {/* With nothing found anywhere, "No matches" says it once, with why there may be more; this stays while a content filter is on, to undo it. */}
      {content && (!noMatches || filtersOn > 0) && (
        <section className="search-content">
          <h2 className={`section-label ${live.length || past.length || notes.length ? '' : 'first'}`}>
            In conversations {!!resp?.enabled && resp.total > 0 && <span className="count">{resp.total}</span>}
          </h2>
          {error && <ReadFailed what="Couldn't search the conversations." error={error} onRetry={() => void run(0)} busy={busy} />}
          {!noMatches && untold.map((why) => <p key={why} className="panel-msg">{why}</p>)}

          <div className="search-results">
            {resp?.enabled && hits.length === 0 && !busy && !noMatches && <p className="panel-msg">Nothing said matches.</p>}
            {hits.map((hit) => (
              <article key={`${hit.host}:${hit.kind}:${hit.ref ?? hit.uid}`} className="search-hit">
                <button className="search-hit-head" onClick={() => onOpenHit(hit.host, hit)}>
                  <span className="chip">
                    <AgentLogo id={hit.harness} />
                  </span>
                  <span className="stack">
                    <span className="name" dir="auto">{hit.title}</span>
                    <span className="sub">
                      {/* The count first: a narrow screen cuts the end of this line. */}
                      {[`${hit.matches} match${hit.matches === 1 ? '' : 'es'}`, hit.host, hit.kind === 'chat' ? 'side chat' : hit.harness, dayYear(hit.at)]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    {hit.cwd && <span className="sub path">{hit.cwd}</span>}
                  </span>
                </button>
                <div className="search-excerpts">
                  {hit.excerpts.map((ex, i) => (
                    <button key={i} className="search-excerpt" onClick={() => onOpenHit(hit.host, hit, ex.seq ?? ex.msgId ?? undefined)}>
                      <span className="search-excerpt-role">{ex.role === 'assistant' ? 'agent' : ex.role === 'system' ? 'other' : ex.role}</span>
                      <span dir="auto">
                        <Highlighted snippet={ex.snippet} />
                      </span>
                    </button>
                  ))}
                </div>
              </article>
            ))}
          </div>

          {resp && loaded < resp.total && (
            <button className="btn" disabled={busy} onClick={() => void run(loaded)}>
              {busy ? 'Loading…' : 'Load more'}
            </button>
          )}
          {busy && !resp && <p className="panel-msg">Searching…</p>}
        </section>
      )}
    </div>
  );
}

/** A chip that says what it's set to, in the accent once it narrows, and opens its menu. */
function FilterChip({ title, label, on, items, sheet }: { title: string; label: string; on: boolean; items: MenuEntry[]; sheet: boolean }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button ref={ref} type="button" className={`filter-chip ${on ? 'on' : ''}`} aria-label={`${title}: ${label}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span>{label}</span>
        <Icon name="chevron-down" size={12} />
      </button>
      <AhMenu label={title} trigger={ref} open={open} onOpenChange={setOpen} sheet={sheet} items={items} />
    </>
  );
}
