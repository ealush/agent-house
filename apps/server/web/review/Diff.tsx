import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { FileDiff } from '../patch.ts';
import { Icon } from '../icons.tsx';
import { useWordsVersion } from '../useKeptWords.ts';
import { dropWords, keepWords, wordsOf } from '../words.ts';
import type { Finding } from '../reviewApi.ts';
import { pickedLines, type AskedLines } from './askLines.ts';

export const SEV_WORD: Record<string, string> = { blocking: 'Blocking', should: 'Should', nit: 'Nit' };

export type { AskedLines };

export type Severity = 'blocking' | 'should' | 'nit';

const STATE_WORD: Record<string, string> = { sent: 'with the agent', addressed: 'fixed', wontfix: "won't fix" };
/** What a line is, said without its colour: the sign a patch gives it, and the word for a screen reader. */
const SIGN = { add: '+', del: '−', ctx: ' ' } as const;
const KIND_WORD = { add: 'Added', del: 'Removed', ctx: 'Unchanged' } as const;

/** Lockfiles, generated outputs, and size baselines start folded so real code comes first. */
export function isGeneratedFile(path: string): boolean {
  const p = path.toLowerCase();
  const name = p.split('/').pop() ?? p;
  if (['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'cargo.lock', 'package.resolved', 'gemfile.lock', 'poetry.lock', 'go.sum', 'llms.txt', 'llms-full.txt'].includes(name)) return true;
  if (name.includes('bundle-size.baseline') || name.endsWith('.snap') || name.endsWith('.min.js') || name.endsWith('.min.css') || name.endsWith('.pb.go') || name.endsWith('.g.dart') || /\.generated\.[^.]+$/.test(name)) return true;
  if (p.startsWith('dist/') || p.includes('/dist/') || p.startsWith('generated/') || p.includes('/generated/')) return true;
  return false;
}

/**
 * Scroll an element into view, and again a frame later if it isn't there: WebKit drops the
 * first scroll while a phone's tab change is still settling (the line stayed 9,000 px down).
 */
export function bringIntoView(el: HTMLElement, block: ScrollLogicalPosition) {
  el.scrollIntoView({ block });
  requestAnimationFrame(() => {
    const r = el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight) el.scrollIntoView({ block });
  });
}

/** A finding's first line is its title; the rest is the why. */
export function splitNote(text: string): { title: string; body: string } {
  const t = text.trim();
  const nl = t.indexOf('\n');
  const first = (nl < 0 ? t : t.slice(0, nl)).trim();
  const rest = nl < 0 ? '' : t.slice(nl + 1).trim();
  if (first.length <= 140) return { title: first, body: rest };
  return { title: `${first.slice(0, 137).trimEnd()}…`, body: t };
}

export function SeveritySeg({ value, onChange }: { value: Severity; onChange: (s: Severity) => void }) {
  return (
    <div className="seg sev-seg" role="radiogroup" aria-label="Severity">
      {(['blocking', 'should', 'nit'] as const).map((s) => (
        <button key={s} type="button" role="radio" aria-checked={value === s} className={`${value === s ? 'on' : ''} sev-${s}`} onClick={() => onChange(s)}>
          {s === 'blocking' ? 'Blocking' : s === 'should' ? 'Should' : 'Nit'}
        </button>
      ))}
    </div>
  );
}

type Picked = { file: string; i: number; j?: number; writing?: boolean };
/**
 * A comment you were writing on a layer's lines, by layer: gone back to look at something, you find it
 * as you left it, also after the page was closed or loaded again (words.ts). Until it's sent, queued or asked.
 */
type KeptComment = { sev: Severity; open: (Picked & { text: string[] }) | null };
const kept = {
  get(id: string): ({ draft: string } & KeptComment) | undefined {
    const w = wordsOf('comment', '', id);
    return w && { draft: w.text, ...(w.data as KeptComment) };
  },
  set: (id: string, { draft, ...data }: { draft: string } & KeptComment) => void keepWords({ kind: 'comment', base: '', uid: id, text: draft, data }),
  delete: (id: string) => dropWords('comment', '', id),
};
/** The words of the lines picked: what says they're still the same ones. */
const wordsAt = (files: FileDiff[], at: Picked) => {
  const lines = files.find((f) => f.path === at.file)?.lines ?? [];
  return [at.i, at.j ?? at.i].map((i) => (lines[i] ? `${lines[i].kind} ${lines[i].text}` : ''));
};
/** Where that comment was, if those lines are still there. */
function keptAt(id: string, files: FileDiff[]): Picked | null {
  const was = kept.get(id)?.open;
  if (!was) return null;
  const { text, ...at } = was;
  return wordsAt(files, at).every((t, n) => t === text[n]) ? at : null;
}

/**
 * A layer's patch with its findings drawn on the lines they're about. Click a
 * line (or Enter on it) to file a finding there, or to ask the reviewer about
 * it; Shift+click another line of the file to take a range. The first line you
 * write is the finding's title. Large files start folded.
 */
export function ReviewDiff({
  id,
  files,
  findings,
  onFile,
  onSendLine,
  sessionName,
  onAsk,
  onAskFile,
  touch = false,
  jump = null,
  onJumpMissed,
  viewed,
  onViewed,
  onLoad,
  gitHub,
}: {
  /** The layer it's of: what a comment left half-written is kept by. */
  id: string;
  /** The patch, read into files (parsePatch). */
  files: FileDiff[];
  findings: Finding[];
  onFile?: (f: { path: string; lineStart: number; lineEnd: number; title: string; body: string; severity: Severity }) => Promise<void>;
  /** Log a line comment and send it straight back to the originating/owner session. */
  onSendLine?: (f: { path: string; lineStart: number; lineEnd: number; title: string; body: string; severity: Severity }) => Promise<void>;
  sessionName?: string | null;
  /** Bring the lines to the reviewer, with what you wrote as the start of your question. */
  onAsk?: (lines: AskedLines, note: string) => void;
  onAskFile?: (path: string) => void;
  /** A finger, not a pointer: a second tap stretches the selection, and a bar at the bottom asks or files. */
  touch?: boolean;
  /** A file or a line to bring into view (a finding's line by its number on the new side, or a file's header); `n` tells one ask from the next. */
  jump?: { path: string; line: number | null; removed?: boolean; n: number } | null;
  /** The file or line asked for isn't in this patch. */
  onJumpMissed?: () => void;
  /** Files you've marked viewed: they start folded. */
  viewed?: Set<string>;
  onViewed?: (path: string, on: boolean) => void;
  /** Read a file whose lines didn't come with the rest. */
  onLoad?: (path: string) => void;
  /** The pull request's files on GitHub, for one too long for this page. */
  gitHub?: { href: string; onOpen: (path: string) => void };
}) {
  // The line you clicked, and the other end of a Shift+click range.
  const [found] = useState(() => keptAt(id, files));
  const [open, setOpen] = useState<Picked | null>(found);
  const [draft, setDraft] = useState(() => kept.get(id)?.draft ?? '');
  const [sev, setSev] = useState<Severity>(() => kept.get(id)?.sev ?? 'should');
  /** Written in here: emptied since, it's let go. */
  const touched = useRef(!!draft);
  // Left by a page that closed, found after this was drawn.
  const version = useWordsVersion();
  useEffect(() => {
    const was = kept.get(id);
    if (!was || draft.trim() || open) return;
    setDraft(was.draft);
    setSev(was.sev);
    setOpen(keptAt(id, files));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, id, files]);
  useEffect(() => {
    if (draft.trim()) kept.set(id, { draft, sev, open: open && { ...open, text: wordsAt(files, open) } });
    else if (touched.current) kept.delete(id);
    touched.current = !!draft.trim();
  }, [id, files, open, draft, sev]);
  /** It's gone where it was going (said here too: the page may have been left meanwhile). */
  const written = () => {
    kept.delete(id);
    setOpen(null);
    setDraft('');
  };
  const [busy, setBusy] = useState<'save' | 'send' | null>(null);
  const [unfolded, setUnfolded] = useState<Set<string>>(() => new Set());
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  // Long files you asked to see whole.
  const [whole, setWhole] = useState<Set<string>>(() => new Set());
  const marks = useMemo(() => {
    const m = new Map<string, Finding[]>();
    for (const f of findings) {
      if (!f.path || !f.lineStart || f.state === 'dismissed' || f.state === 'proposed') continue;
      const k = `${f.path}:${f.lineStart}`;
      m.set(k, [...(m.get(k) ?? []), f]);
    }
    return m;
  }, [findings]);

  // Bring the asked-for line into view: its file unfolded first, then the line centred and focused.
  const [landing, setLanding] = useState<{ path: string; line: number | null; removed: boolean } | null>(null);
  useEffect(() => {
    if (!jump) return;
    const file = files.find((f) => f.path === jump.path);
    // A line by its number on its side: the new side, or the old one for a removed line.
    const at = (l: FileDiff['lines'][number]) => l.n === jump.line && (jump.removed ? l.kind === 'del' : l.kind === 'add' || l.kind === 'ctx');
    // Its lines aren't here yet: they're asked for, and this looks again once they are.
    if (file && jump.line !== null && (file.missing === 'unread' || file.missing === 'busy')) return file.missing === 'unread' ? onLoad?.(jump.path) : undefined;
    if (!file || (jump.line !== null && !file.lines.some(at))) return onJumpMissed?.();
    // A file's header shows it as it is (folded or not); a line needs its file open.
    if (jump.line !== null) {
      setFolded((s) => (s.has(jump.path) ? new Set([...s].filter((x) => x !== jump.path)) : s));
      setUnfolded((s) => (s.has(jump.path) ? s : new Set([...s, jump.path])));
      if (file.lines.findIndex(at) >= FIRST_LINES) setWhole((s) => new Set([...s, jump.path]));
    }
    setLanding({ path: jump.path, line: jump.line, removed: !!jump.removed });
  }, [jump?.n, files]);
  useEffect(() => {
    if (!landing) return;
    const section = [...document.querySelectorAll<HTMLElement>('.review-diff section[data-path]')].find((x) => x.dataset.path === landing.path);
    const el = landing.line === null ? section?.querySelector<HTMLElement>('.diff-file') : section?.querySelector<HTMLElement>(landing.removed ? `.dl.del[data-o="${landing.line}"]` : `.dl[data-n="${landing.line}"]`);
    if (!el) return;
    if (landing.line === null) {
      setLanding(null);
      bringIntoView(section!, 'start');
      el.focus({ preventScroll: true });
      return;
    }
    setLanding(null);
    bringIntoView(el, 'center');
    if (!el.hasAttribute('tabindex')) el.tabIndex = -1;
    el.focus({ preventScroll: true });
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 1600);
  }, [landing, unfolded, folded, whole]);

  // Hoisted (function declarations below): read by the file blocks when they're called.
  const ctl = useRef<Ctl>({ submit, ask, onAskFile, onViewed, onLoad, gitHub });
  ctl.current = { submit, ask, onAskFile, onViewed, onLoad, gitHub };

  if (!files.length) return <p className="panel-msg">No changes.</p>;

  function ask(lines: FileDiff['lines'], path: string) {
    if (!open || !onAsk) return;
    onAsk(pickedLines(lines, path, open.i, open.j), draft.trim());
    written();
  }

  async function submit(path: string, lineStart: number, lineEnd: number, sendNow = false) {
    const { title, body } = splitNote(draft);
    const fn = sendNow ? onSendLine : onFile;
    if (!title || !fn) return;
    setBusy(sendNow ? 'send' : 'save');
    try {
      await fn({ path, lineStart, lineEnd, title, body, severity: sev });
      written();
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="diff review-diff" data-rove=".dl.pickable">
      {files.map((f, fi) => {
        const mine = open?.file === f.path;
        return (
          <FileBlock
            key={f.path}
            f={f}
            fi={fi}
            seen={!!viewed?.has(f.path)}
            isFolded={folded.has(f.path)}
            isUnfolded={unfolded.has(f.path)}
            full={whole.has(f.path)}
            open={mine ? open : null}
            asLeft={mine && open === found}
            draft={mine ? draft : ''}
            sev={mine ? sev : 'should'}
            busy={mine ? busy : null}
            marks={marks}
            touch={touch}
            sessionName={sessionName ?? null}
            canFile={!!onFile}
            canSend={!!onSendLine}
            canAsk={!!onAsk}
            canAskFile={!!onAskFile}
            canView={!!onViewed}
            setOpen={setOpen}
            setDraft={setDraft}
            setSev={setSev}
            setFolded={setFolded}
            setUnfolded={setUnfolded}
            setWhole={setWhole}
            ctl={ctl}
          />
        );
      })}
      {touch && open && !open.writing && (() => {
        const f = files.find((x) => x.path === open.file);
        if (!f) return null;
        const p = pickedLines(f.lines, f.path, open.i, open.j);
        const anchor = f.lines[open.i];
        const fileable = !!onFile && anchor.kind !== 'del' && anchor.n !== null;
        return (
          <div className="pick-bar-touch" role="toolbar" aria-label={`Lines ${p.start} to ${p.end} of ${p.path}`}>
            <div className="ptb-head">
              <span className="ptb-what">
                <span className="ptb-title">{p.start === p.end ? (p.removed ? 'Removed line' : 'Line') : p.removed ? 'Removed lines' : 'Lines'} {p.start === p.end ? p.start : `${p.start}–${p.end}`}</span>
                <span className="hint">{p.path.split('/').pop()} · tap another line to stretch</span>
              </span>
              <button type="button" className="icon-btn round" aria-label="Clear the selection" onClick={() => setOpen(null)}>
                <Icon name="close" size={16} />
              </button>
            </div>
            <div className="ptb-actions">
              {onAsk && (
                <button type="button" className="btn primary" onClick={() => ask(f.lines, f.path)}>
                  <Icon name="sparkle" size={15} /> Ask reviewer
                </button>
              )}
              {fileable && (
                <button type="button" className="btn" onClick={() => setOpen({ ...open, writing: true })}>
                  <Icon name="send" size={15} /> Comment / Send
                </button>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
}

/** Lines of a file shown before "Show all": the app's 300. */
const FIRST_LINES = 300;

type Set_<T> = React.Dispatch<React.SetStateAction<T>>;
/** What a file's block calls back into the diff for, read when it's called (the block itself redraws only when its own props change). */
type Ctl = {
  submit: (path: string, lineStart: number, lineEnd: number, sendNow?: boolean) => Promise<void>;
  ask: (lines: FileDiff['lines'], path: string) => void;
  onAskFile?: (path: string) => void;
  onViewed?: (path: string, on: boolean) => void;
  onLoad?: (path: string) => void;
  gitHub?: { href: string; onOpen: (path: string) => void };
};

/**
 * One file of the patch: its header (pinned while you read it), its lines, the findings on
 * them and the comment box on the line you picked. Memoized: picking a line, typing a comment
 * or a finding landing on one file redraws that file, not the whole patch.
 */
const FileBlock = memo(function FileBlock({
  f,
  fi,
  seen,
  isFolded,
  isUnfolded,
  full,
  open,
  asLeft,
  draft,
  sev,
  busy,
  marks,
  touch,
  sessionName,
  canFile,
  canSend,
  canAsk,
  canAskFile,
  canView,
  setOpen,
  setDraft,
  setSev,
  setFolded,
  setUnfolded,
  setWhole,
  ctl,
}: {
  f: FileDiff;
  fi: number;
  seen: boolean;
  isFolded: boolean;
  isUnfolded: boolean;
  full: boolean;
  open: Picked | null;
  /** The comment is as you left it, before you went elsewhere: it doesn't take the focus. */
  asLeft: boolean;
  draft: string;
  sev: Severity;
  busy: 'save' | 'send' | null;
  marks: Map<string, Finding[]>;
  touch: boolean;
  sessionName: string | null;
  canFile: boolean;
  canSend: boolean;
  canAsk: boolean;
  canAskFile: boolean;
  canView: boolean;
  setOpen: Set_<Picked | null>;
  setDraft: Set_<string>;
  setSev: Set_<Severity>;
  setFolded: Set_<Set<string>>;
  setUnfolded: Set_<Set<string>>;
  setWhole: Set_<Set<string>>;
  ctl: React.RefObject<Ctl>;
}) {
  const onFile = canFile;
  const onSendLine = canSend;
  const onAsk = canAsk;
  const onAskFile = canAskFile ? (path: string) => ctl.current.onAskFile?.(path) : undefined;
  const onViewed = canView ? (path: string, on: boolean) => ctl.current.onViewed?.(path, on) : undefined;
  const submit = (path: string, a: number, b: number, now?: boolean) => ctl.current.submit(path, a, b, now);
  const ask = (lines: FileDiff['lines'], path: string) => ctl.current.ask(lines, path);
        const generated = isGeneratedFile(f.path);
  const big = f.lines.length > 400;
  const autoFold = big || generated || seen;
  const shut = isFolded || (autoFold && !isUnfolded);
  // A long file shows its first lines, then the rest on asking: thousands of lines aren't built until you want them.
  const shown = full || f.lines.length <= FIRST_LINES ? f.lines : f.lines.slice(0, FIRST_LINES);
  const toggle = () => {
    if (autoFold) setUnfolded((s) => (s.has(f.path) ? new Set([...s].filter((x) => x !== f.path)) : new Set([...s, f.path])));
    else setFolded((s) => (s.has(f.path) ? new Set([...s].filter((x) => x !== f.path)) : new Set([...s, f.path])));
  };
  return (
    <section key={f.path} className="diff-block" data-path={f.path}>
      <div className="diff-file-row">
        <button type="button" className="diff-file" onClick={toggle} aria-expanded={!shut}>
          <span className={`fold-mark ${shut ? 'shut' : ''}`} aria-hidden>
            <Icon name="chevron-down" size={14} />
          </span>
          <span className="grow file-path" title={f.path}>
            {touch ? (
              <>
                <b>{f.path.split('/').pop()}</b> {f.path.includes('/') && <span className="file-dir">{f.path.slice(0, f.path.lastIndexOf('/'))}</span>}
              </>
            ) : (
              <>
                {f.path.slice(0, f.path.lastIndexOf('/') + 1)}
                <b>{f.path.slice(f.path.lastIndexOf('/') + 1)}</b>
              </>
            )}
          </span>
          {f.was && <span className="file-tag" title={`It was ${f.was}`}>renamed</span>}
          {f.binary && <span className="file-tag">binary</span>}
          {generated && <span className="file-tag">generated</span>}
          <span className="add-n">+{f.add}</span>
          <span className="del-n">−{f.del}</span>
        </button>
        {onViewed && (
          <label className="viewed-box" title={f.missing ? 'Load it first' : "Mark it viewed: it folds, and counts toward what you've read of this revision"}>
            <input
              type="checkbox"
              disabled={!!f.missing}
              checked={seen}
              aria-label={`Viewed ${f.path}`}
              onChange={(e) => {
                const on = e.target.checked;
                // Viewed folds it (and a fold you opened goes with it); its header stays where you can see it.
                setUnfolded((s) => new Set([...s].filter((x) => x !== f.path)));
                setFolded((s) => new Set([...s].filter((x) => x !== f.path)));
                if (on && open?.file === f.path) setOpen(null);
                onViewed(f.path, on);
                const section = e.target.closest('section');
                if (on && section && section.getBoundingClientRect().top < 0) requestAnimationFrame(() => section.scrollIntoView({ block: 'start' }));
              }}
            />
            {!touch && <span>Viewed</span>}
          </label>
        )}
        {onAskFile && (
          <button type="button" className="icon-btn file-ask" onClick={() => onAskFile(f.path)} aria-label={`Discuss ${f.path} with the reviewer`} title="Discuss this file with the reviewer">
            <Icon name="chat" size={16} />
          </button>
        )}
      </div>
      {f.missing === 'long' || f.missing === 'elsewhere' ? (
        <a className="diff-fold" href={ctl.current.gitHub?.href} target="_blank" rel="noreferrer" onClick={() => ctl.current.gitHub?.onOpen(f.path)}>
          Too long to show here · {f.missing === 'long' ? 'Read it on GitHub' : 'Opened on GitHub'}
        </a>
      ) : f.missing ? (
        <button type="button" className="diff-fold" disabled={f.missing === 'busy'} onClick={() => {
            // Asked for by itself, it comes open, however long.
            setUnfolded((s) => new Set([...s, f.path]));
            ctl.current.onLoad?.(f.path);
          }}>
          {f.missing === 'busy' ? 'Loading…' : `Not loaded · Show its ${(f.add + f.del).toLocaleString()} changed line${f.add + f.del === 1 ? '' : 's'}`}
        </button>
      ) : shut ? (
        <button type="button" className="diff-fold" onClick={toggle}>
          {`${seen ? 'Viewed · ' : generated ? 'Generated · ' : ''}Show ${f.lines.length} line${f.lines.length === 1 ? '' : 's'}`}
        </button>
      ) : (
        <>
          <div className="diff-lines">
          {shown.map((l, i) => {
            const here = l.kind !== 'hunk' && l.kind !== 'del' && l.n !== null ? marks.get(`${f.path}:${l.n}`) : undefined;
            // A finding goes on a line of the new side; a question can be about any line, removed ones too.
            const fileable = !!onFile && l.kind !== 'hunk' && l.kind !== 'del' && l.n !== null;
            const pickable = l.kind !== 'hunk' && (fileable || !!onAsk);
            const mine = open?.file === f.path;
            const first = mine ? Math.min(open.i, open.j ?? open.i) : -1;
            const last = mine ? Math.max(open.i, open.j ?? open.i) : -1;
            const inRange = mine && i >= first && i <= last;
            // By touch, the box opens only once you choose Comment in the bar.
            const isOpen = mine && i === last && (!touch || !!open.writing);
            const selectedNewNums = mine ? f.lines.slice(first, last + 1).filter((x) => x.kind !== 'hunk' && x.kind !== 'del' && x.n !== null).map((x) => x.n!) : [];
            const rangeStart = selectedNewNums.length ? Math.min(...selectedNewNums) : null;
            const rangeEnd = selectedNewNums.length ? Math.max(...selectedNewNums) : null;
            const anchorFileable = !!onFile && rangeStart !== null && rangeEnd !== null;
            // One Tab stop a file, its first line you can pick; the arrows move between its lines (data-rove).
            const stop = pickable && f.lines.findIndex((x) => x.kind !== 'hunk' && ((!!onFile && x.kind !== 'del' && x.n !== null) || !!onAsk)) === i;
            const kind = l.kind === 'hunk' ? null : l.kind;
            const marked = here ? `, ${here.length} finding${here.length > 1 ? 's' : ''}` : '';
            const pick = (shift: boolean) => {
              // By touch there's no Shift: a tap on another line of the file stretches the selection to it.
              if ((shift || touch) && mine && !(touch && i === open.i && open.j === undefined)) setOpen({ file: f.path, i: open.i, j: i === open.i ? undefined : i });
              else setOpen(mine && open.i === i && open.j === undefined ? null : { file: f.path, i });
            };
            return (
              <div key={i}>
                <div
                  className={`dl ${l.kind} ${pickable ? 'pickable' : ''} ${here ? 'marked' : ''} ${inRange ? 'picked' : ''}`}
                  tabIndex={pickable ? (stop ? 0 : -1) : undefined}
                  data-n={l.kind !== 'hunk' && l.kind !== 'del' && l.n !== null ? l.n : undefined}
                data-o={l.kind === 'del' && l.n !== null ? l.n : undefined}
                  role={pickable ? 'button' : undefined}
                  aria-pressed={pickable ? inRange : undefined}
                  aria-label={pickable && kind ? `${KIND_WORD[kind]} line ${l.n ?? ''}: ${l.text}${marked}` : undefined}
                  onClick={(e) => pickable && pick(e.shiftKey)}
                  onKeyDown={(e) => {
                    if (pickable && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      pick(e.shiftKey);
                    }
                  }}
                >
                  <span className="ln">{here ? <span className={`mark sev-${here[0].severity}`} aria-hidden /> : null}{l.n ?? ''}</span>
                  {kind && (
                    <span className="sign" aria-hidden>
                      {SIGN[kind]}
                    </span>
                  )}
                  {kind && !pickable && <span className="sr-only">{`${KIND_WORD[kind]} line${marked}: `}</span>}
                  <span className="code">{l.text || ' '}</span>
                </div>
                {here?.map((x) => {
                  const why = (x.note && x.state !== 'open' ? x.note : x.body.split('\n---\n')[0]).split('\n')[0].trim();
                  return (
                    <div key={x.id} className={`finding-inline sev-${x.severity} ${x.state}`}>
                      <span className="fi-head">
                        <span className={`sev-chip sev-${x.severity}`}>{SEV_WORD[x.severity] ?? x.severity}</span>
                        <span className="grow">{x.title}</span>
                        {x.state !== 'open' && <span className="hint">{STATE_WORD[x.state] ?? x.state}</span>}
                      </span>
                      {why && <span className="fi-body">{why.length > 200 ? `${why.slice(0, 199)}…` : why}</span>}
                    </div>
                  );
                })}
                {isOpen && (
                  <form
                    className="comment-box"
                    data-confirm
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (anchorFileable) void submit(f.path, rangeStart!, rangeEnd!, !!onSendLine);
                    }}
                  >
                    {open.j !== undefined && <p className="hint range-hint">{(() => { const p = pickedLines(f.lines, f.path, open.i, open.j); return `${p.removed ? 'Removed lines' : 'Lines'} ${p.start}–${p.end}`; })()}</p>}
                    <textarea
                      autoFocus={!asLeft}
                      value={draft}
                      disabled={busy !== null}
                      onChange={(e) => setDraft(e.target.value)}
                      placeholder={anchorFileable ? `Comment on ${f.path}:${rangeStart}${rangeEnd! > rangeStart! ? `–${rangeEnd}` : ''}… Send directly to ${sessionName || 'the session'}, queue as a finding, or ask the reviewer.` : 'What do you want to know about these lines?'}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.stopPropagation();
                          setOpen(null);
                        }
                        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                          e.preventDefault();
                          if (anchorFileable) void submit(f.path, rangeStart!, rangeEnd!, !!onSendLine);
                          else ask(f.lines, f.path);
                        }
                      }}
                    />
                    <div className="row-actions">
                      {anchorFileable && <SeveritySeg value={sev} onChange={setSev} />}
                      <span className="spacer" />
                      <button type="button" className="btn ghost small" disabled={busy !== null} onClick={() => setOpen(null)}>
                        Cancel
                      </button>
                      {onAsk && (
                        <button type="button" className={`btn small ${anchorFileable ? '' : 'primary'}`} disabled={busy !== null} onClick={() => ask(f.lines, f.path)} title="Bring these lines to the reviewer, with what you wrote">
                          <Icon name="chat" size={14} /> Ask reviewer
                        </button>
                      )}
                      {anchorFileable && (
                        <button type="button" className="btn small" disabled={busy !== null || !draft.trim()} onClick={() => void submit(f.path, rangeStart!, rangeEnd!, false)} title="Queue this comment so you can send several together">
                          {busy === 'save' ? 'Saving…' : 'Queue comment'}
                        </button>
                      )}
                      {anchorFileable && onSendLine && (
                        <button type="submit" className="btn primary small" disabled={busy !== null || !draft.trim()} title={`Send this comment straight to ${sessionName || 'the session'} to fix`}>
                          <Icon name="send" size={13} /> {busy === 'send' ? 'Sending…' : `Send to ${sessionName || 'session'}`}
                        </button>
                      )}
                      {anchorFileable && !onSendLine && (
                        <button type="submit" className="btn primary small" disabled={busy !== null || !draft.trim()}>
                          {busy === 'save' ? 'Saving…' : 'Add finding'}
                        </button>
                      )}
                    </div>
                  </form>
                )}
              </div>
            );
          })}
          </div>
          {shown.length < f.lines.length && (
            <button type="button" className="diff-fold more" onClick={() => setWhole((s) => new Set([...s, f.path]))}>
              Show all {f.lines.length} lines ({f.lines.length - shown.length} more)
            </button>
          )}
        </>
      )}
    </section>
  );
});
