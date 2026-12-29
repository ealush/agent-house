import { useEffect, useMemo, useRef, useState } from 'react';
import { chose } from './askGuard.ts';
import { plainSnippet } from './snippet.ts';
import type { HistoryItem, SearchHit, SearchQuery, SearchResponse, Win } from './api.ts';
import { Keycaps, MOD } from './shortcuts.tsx';
import { look } from './agents.ts';
import { day } from './dates.ts';
import { age as ago } from './agents.ts';
import { AgentLogo } from './logos.tsx';
import { sessionLine } from './sessionLine.tsx';
import { historyLine } from './historyLine.tsx';
import { useSavedGroups, useSessionOrder, useSessionSort } from './groupOrder.ts';
import { sidebarOrder } from './sessionOrder.ts';
import { SheetBar } from './sheet.tsx';
import { useAhDialog } from './dialog.tsx';
import { StatusDot } from './states.tsx';
import { useCombobox } from './combobox.ts';
import { useHeldPick } from './heldPick.ts';
import { useStand } from './heldList.ts';
import { Icon } from './icons.tsx';
import { noteTitle, type Note } from './notes.ts';
import { useNotes } from './useNotes.ts';
import { searchNotes } from './searchFilter.ts';

type Props = {
  windows: Win[];
  history: HistoryItem[];
  /** Host names to run content search against (each answers for itself). */
  hosts: string[];
  onSearchContent: (host: string, q: SearchQuery, signal: AbortSignal) => Promise<SearchResponse>;
  onPick: (key: string) => void;
  onResume: (host: string, ref: string) => void;
  /** Open a content hit: a transcript at its seq, or a chat at its message. */
  onContent: (host: string, hit: SearchHit) => void;
  /** Open a live session as a new pane beside the focused one (⌘↵ / Ctrl+↵). Absent when splitting is unavailable. */
  onSplit?: (key: string) => void;
  /** Opened to pick a new pane (Open as a new pane, Pane mode o): plain Enter tiles too. */
  tile?: boolean;
  /** Opens one of this device's notes, found by its words; absent where the host keeps none. */
  onNote?: (id: string) => void;
  /** Open the full search page with the current query. */
  onShowAll: (q: string) => void;
  onClose: () => void;
};

export { score } from './fuzzy.ts';
import { rate } from './fuzzy.ts';

export type Filters = { h?: string; s?: string; p?: string; m?: string; in?: string; role?: string };

/** `h:claude s:waiting p:vest m:opus in:chats role:user free text` → filters + fuzzy text (F27, issue #9). */
export function parseQuery(q: string): { text: string; f: Filters } {
  const f: Filters = {};
  const text = q
    .split(/\s+/)
    .filter((tok) => {
      const m = tok.match(/^(h|s|p|m|in|role):(.+)$/);
      if (m) f[m[1] as keyof Filters] = m[2].toLowerCase();
      return !m;
    })
    .join(' ');
  return { text, f };
}

const has = (v: string | null | undefined, want?: string) => !want || (v ?? '').toLowerCase().includes(want);

type Row = { kind: 'win'; w: Win; near: number; s: number } | { kind: 'note'; n: Note; s: number } | { kind: 'hist'; h: HistoryItem; near: number; s: number };
const rowKey = (r: Row) => (r.kind === 'win' ? `win:${r.w.key}` : r.kind === 'note' ? `note:${r.n.id}` : `hist:${r.h.host}:${r.h.ref}`);
const hitKey = (hit: SearchHit) => `${hit.host}:${hit.kind}:${hit.ref ?? hit.uid}`;

/** Renders a server snippet as plain prose, turning its highlight markers into <mark>. */
export function Highlighted({ snippet }: { snippet: string }) {
  snippet = plainSnippet(snippet);
  const out: React.ReactNode[] = [];
  let marked = false;
  let buf = '';
  let n = 0;
  const flush = () => {
    if (!buf) return;
    out.push(marked ? <mark key={n++}>{buf}</mark> : <span key={n++}>{buf}</span>);
    buf = '';
  };
  for (const ch of snippet) {
    if (ch === '\u0001') {
      flush();
      marked = true;
    } else if (ch === '\u0002') {
      flush();
      marked = false;
    } else buf += ch;
  }
  flush();
  return <>{out}</>;
}

const hitDate = (at: number) => (at ? day(at) : '');

export function Switcher({ windows, history, hosts, onSearchContent, onPick, onResume, onContent, onShowAll, onSplit, onNote, onClose, tile = false }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(ref, onClose, true);
  const [q, setQ] = useState('');
  const [content, setContent] = useState<SearchHit[]>([]);
  const [contentNote, setContentNote] = useState<string | null>(null);
  const runId = useRef(0);

  useEffect(() => ref.current?.showModal(), []);

  const savedGroups = useSavedGroups(hosts.length > 1);
  const sort = useSessionSort();
  const order = useSessionOrder();
  const book = useNotes();
  const found = useMemo(() => {
    const { text, f } = parseQuery(q);
    const rank = new Map(sidebarOrder(windows, hosts.length > 1, savedGroups, sort, order).map((w, i) => [w.key, i]));
    const live: Row[] = windows
      .filter((w) => (has(w.agent ?? w.command, f.h) || has(w.host, f.h) || has(w.runsOn?.name ?? null, f.h)) && has(w.status, f.s) && has(w.project, f.p) && has(w.model, f.m))
      .map((w) => ({ kind: 'win' as const, w, ...rate(text, w.title, `${w.title} ${w.name} ${w.project} ${w.agent ?? w.command} ${w.session} ${w.branch ?? ''}`) }))
      .filter((r) => r.s > 0)
      .sort((a, b) => b.near - a.near || b.s - a.s || (rank.get(a.w.key) ?? 0) - (rank.get(b.w.key) ?? 0));
    // History only joins once you type: the empty switcher is for jumping between live sessions.
    const past: Row[] =
      text || f.h || f.p || f.m
        ? history
            .filter((h) => (has(h.harness, f.h) || has(h.host, f.h) || has(h.runsOn?.name ?? null, f.h)) && has(h.project, f.p) && has(h.model, f.m) && (!f.s || 'ended saved'.includes(f.s)))
            .map((h) => ({ kind: 'hist' as const, h, ...rate(text, h.title, `${h.title} ${h.project} ${h.harness}`) }))
            .filter((r) => r.s > 0)
            .sort((a, b) => b.near - a.near || b.s - a.s || b.h.at - a.h.at)
        : [];
    // Notes by their words, after the live sessions, as the app's switcher has them (never when tiling a pane).
    const notes: Row[] = onNote && !tile ? searchNotes(book.list(), text, 4).map((n) => ({ kind: 'note' as const, n, s: 0 })) : [];
    return { live, notes, past };
  }, [windows, history, hosts, q, savedGroups, book.version, onNote, tile, sort, order]);
  // Sessions work, ask and finish while this is open: a row stays where you saw it until you type.
  const results = [useStand(found.live, rowKey, q), useStand(found.notes, rowKey, q), useStand(found.past, rowKey, q)].flat().slice(0, 14);

  // Content search (issue #9): debounced, one query per host, merged below
  // the metadata results under their own heading.
  useEffect(() => {
    const { text, f } = parseQuery(q);
    const id = ++runId.current;
    if (text.trim().length < 2) {
      setContent([]);
      setContentNote(null);
      return;
    }
    const asked = new AbortController(); // the hosts stop a search nobody waits for
    const ask = async () => {
      const query: SearchQuery = {
        q: text,
        ...(f.in === 'transcripts' || f.in === 'chats' ? { scope: f.in } : {}),
        ...(f.role ? { role: f.role } : {}),
        ...(f.p ? { project: f.p } : {}),
        ...(f.h ? { host: f.h } : {}),
        ...(f.m ? { model: f.m } : {}),
        limit: 8,
      };
      const settled = await Promise.allSettled(hosts.map((h) => onSearchContent(h, query, asked.signal)));
      if (runId.current !== id) return;
      const hits: SearchHit[] = [];
      let anyEnabled = false;
      let building = false;
      for (const [index, s] of settled.entries()) {
        if (s.status !== 'fulfilled') continue;
        anyEnabled ||= s.value.enabled;
        building ||= s.value.building;
        hits.push(...s.value.results.map((hit) => ({ ...hit, host: hit.hostId ? hit.host : hosts[index] })));
      }
      setContent(hits.slice(0, 8));
      setContentNote(!anyEnabled ? 'Content search is off (Settings → Search).' : building && !hits.length ? 'Indexing conversations…' : null);
      if (building && !hits.length) timer = setTimeout(ask, 2000); // until there's an answer, or nothing left to index
    };
    let timer = setTimeout(ask, 250);
    return () => { clearTimeout(timer); runId.current++; asked.abort(); };
  }, [q, hosts, onSearchContent]);

  const choose = (r: Row) => (r.kind === 'win' ? onPick(r.w.key) : r.kind === 'note' ? onNote?.(r.n.id) : onResume(r.h.host, r.h.ref));
  const navCount = results.length + content.length;
  const liveRows = results.filter((r) => r.kind === 'win');
  const noteRows = results.filter((r) => r.kind === 'note');
  const histRows = results.filter((r) => r.kind === 'hist');
  const chooseNav = (n: number, split = false) => {
    const r = n < results.length ? results[n] : undefined;
    if (r?.kind === 'win' && split && onSplit) {
      onSplit(r.w.key);
      return;
    }
    if (r) choose(r);
    else if (content[n - results.length]) onContent(content[n - results.length].host, content[n - results.length]);
  };

  const { index: i, pick, step } = useHeldPick([...results.map(rowKey), ...content.map(hitKey)], q);
  const cb = useCombobox(i, navCount, { label: 'Results' });
  return (
    <dialog ref={ref} className="dialog switcher" aria-label="Search or jump" {...dialogProps}>
      <SheetBar onClose={dismiss} />
      <input data-unsent="search"
        data-ahead
        autoFocus
        aria-label="Search or jump"
        {...cb.input}
        value={q}
        placeholder={tile ? 'Open as a new pane…' : 'Jump, resume or search conversations…'}
        enterKeyHint="go"
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') step(1);
          else if (e.key === 'ArrowUp') step(-1);
          else if (e.key === 'Enter' && navCount > 0) {
            chose();
            chooseNav(i, tile || e.metaKey || e.ctrlKey);
          }
          else return;
          e.preventDefault();
        }}
      />
      {navCount === 0 && <p className="switch-empty">Nothing matches. You can narrow by agent, project or place: h:claude, p:ah, in:chats.</p>}
      {contentNote && <p className="switch-note">{contentNote}</p>}
      <div {...cb.list}>
      {liveRows.length > 0 && (
        <div {...cb.group('Sessions')}>
          {histRows.length + noteRows.length > 0 && <div className="switch-head" aria-hidden>Sessions</div>}
          <ul role="presentation">
            {liveRows.map((r, j) => {
              if (r.kind !== 'win') return null;
              const { color } = look(r.w.agent);
              return (
                <li key={r.w.key} role="presentation">
                  <button {...cb.option(j)} className={`switch-item ${j === i ? 'on' : ''}`} style={{ '--agent': color } as React.CSSProperties} onMouseMove={() => j !== i && pick(j)} onClick={() => choose(r)}>
                    <span className="chip">
                      <AgentLogo id={r.w.agent} />
                    </span>
                    <span className="stack">
                      <span className="name" dir="auto">
                        {r.w.title}
                        {r.w.fork ? ' ⑂' : ''}
                      </span>
                      <span className="sub">{sessionLine(r.w, { project: true, host: hosts.length > 1 })}</span>
                    </span>
                    <StatusDot w={r.w} />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {noteRows.length > 0 && (
        <div {...cb.group('Notes')}>
          <div className="switch-head" aria-hidden>Notes</div>
          <ul role="presentation">
            {noteRows.map((r, j) => {
              if (r.kind !== 'note') return null;
              const idx = liveRows.length + j;
              return (
                <li key={r.n.id} role="presentation">
                  <button {...cb.option(idx)} className={`switch-item ${idx === i ? 'on' : ''}`} onMouseMove={() => idx !== i && pick(idx)} onClick={() => choose(r)}>
                    <span className="chip">
                      <Icon name="note" size={16} />
                    </span>
                    <span className="stack">
                      <span className="name" dir="auto">{noteTitle(r.n)}</span>
                      <span className="sub">{['Note', r.n.project?.path.split('/').pop(), ago(r.n.updatedAt)].filter(Boolean).join(' · ')}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {histRows.length > 0 && (
        <div {...cb.group('History')}>
          <div className="switch-head" aria-hidden>History</div>
          <ul role="presentation">
            {histRows.map((r, j) => {
              if (r.kind !== 'hist') return null;
              const idx = liveRows.length + noteRows.length + j;
              const { color } = look(r.h.harness);
              return (
                <li key={`${r.h.host}:${r.h.ref}`} role="presentation">
                  <button {...cb.option(idx)} className={`switch-item ${idx === i ? 'on' : ''}`} style={{ '--agent': color } as React.CSSProperties} onMouseMove={() => idx !== i && pick(idx)} onClick={() => choose(r)}>
                    <span className="chip">
                      <AgentLogo id={r.h.harness} />
                    </span>
                    <span className="stack">
                      <span className="name" dir="auto">
                        {r.h.title}
                        {r.h.fork ? ' ⑂' : ''}
                      </span>
                      <span className="sub">
                        {historyLine(r.h, { project: true, host: hosts.length > 1 })} · {ago(r.h.at)}
                      </span>
                    </span>
                    <span className="pill">Resume</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {content.length > 0 && (
        <div {...cb.group('In conversations')}>
          <div className="switch-head" aria-hidden>In conversations</div>
          <ul role="presentation">
            {content.map((hit, j) => {
              const idx = results.length + j;
              const first = hit.excerpts[0];
              return (
                <li key={hitKey(hit)} role="presentation">
                  <button {...cb.option(idx)} className={`switch-item ${idx === i ? 'on' : ''}`} onMouseMove={() => idx !== i && pick(idx)} onClick={() => onContent(hit.host, hit)}>
                    <span className="chip">
                      <AgentLogo id={hit.harness} />
                    </span>
                    <span className="stack">
                      <span className="name" dir="auto">{hit.title}</span>
                      <span className="sub">
                        {[hosts.length > 1 || hit.hostId ? hit.host : null, hit.kind === 'chat' ? 'side chat' : hit.harness, hitDate(hit.at), `${hit.matches} match${hit.matches === 1 ? '' : 'es'}`].filter(Boolean).join(' · ')}
                      </span>
                      {first && (
                        <span className="excerpt" dir="auto">
                          <Highlighted snippet={first.snippet} />
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      </div>
      {parseQuery(q).text.trim().length >= 2 && (
        <button className="switch-all" onClick={() => onShowAll(parseQuery(q).text.trim())}>
          See all results for “{parseQuery(q).text.trim()}” →
        </button>
      )}
      <div className="switch-foot" aria-hidden>
        <span>
          <Keycaps keys={['↵']} /> {tile ? 'open as a new pane' : `open${onSplit ? ' or resume' : ''}`}
        </span>
        {onSplit && !tile && (
          <span>
            <Keycaps keys={[MOD(), '↵']} /> open as a new pane
          </span>
        )}
      </div>
    </dialog>
  );
}
