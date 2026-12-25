// A layer beyond its diff, so deciding on it never needs GitHub: who opened it, when and why,
// what was said on it, and what happened to it.
import { useEffect, useState, type ReactNode } from 'react';
import { type ContextEvent, type ReviewApi, type Layer, type LayerContext, type PrRef, type ReviewThread, type Stack } from '../reviewApi.ts';
import { Icon } from '../icons.tsx';
import { clock, dayYear, stamp } from '../dates.ts';
import { age } from '../agents.ts';
import { commenter, GitHubText, type ImageUrl } from './GitHubText.tsx';
import { webHref } from '../webHref.ts';

const ms = (iso: string) => Date.parse(iso);
/** Someone GitHub still names: a deleted account answers as "ghost", which says nothing. */
const known = (login: string) => !!login && login !== 'ghost';
/** "Nov 10, 2026", or nothing for a date GitHub didn't give (a bad one must not break the page). */
const dayOf = (iso: string) => (Number.isFinite(ms(iso)) ? dayYear(ms(iso)) : '');

/** "3h ago", "yesterday", "Oct 3", for a line that also says what happened. */
export function ago(iso: string): string {
  const t = ms(iso);
  if (!Number.isFinite(t)) return '';
  const a = age(Math.floor(t / 1000));
  return a === 'now' ? 'just now' : /^\d+[mh]$/.test(a) ? `${a} ago` : a;
}

/** How long ago in days, weeks or months: the age of a pull request, not of a message. */
export function span(iso: string, now = Date.now()): string {
  const t = ms(iso);
  if (!Number.isFinite(t)) return '';
  const days = Math.floor((now - t) / 86_400_000);
  if (days < 1) return 'today';
  if (days < 14) return `${days} day${days === 1 ? '' : 's'} ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  return `${Math.floor(days / 30)} months ago`;
}

const Time = ({ iso, text }: { iso: string; text?: string }) => (
  <time dateTime={iso} title={Number.isFinite(ms(iso)) ? stamp(ms(iso)) : undefined}>
    {text ?? ago(iso)}
  </time>
);

function RefChip({ r, stack, short, onNavigate }: { r: PrRef; stack: Stack; short?: boolean; onNavigate: (pr: number) => void }) {
  const inStack = r.kind === 'pr' ? stack.layers.find((l) => l.pr === r.number) : undefined;
  const state = r.state.toLowerCase();
  if (inStack)
    return (
      <button className="ref-chip in-stack" onClick={() => onNavigate(inStack.pr)} title={`${inStack.title} · open it here`}>
        <span className="role-chip">{inStack.role || `#${inStack.pr}`}</span>
        {!short && <span className="t">{inStack.title}</span>}
      </button>
    );
  return (
    <a className={`ref-chip ${state}`} href={r.url} target="_blank" rel="noreferrer" title={`${r.kind === 'pr' ? 'Pull request' : 'Issue'} #${r.number} · ${state}`}>
      <span className={`ref-state ${state}`} aria-hidden />
      <span className="mono">#{r.number}</span>
      <span className="t">{r.title || (r.kind === 'pr' ? 'Pull request' : 'Issue')}</span>
    </a>
  );
}

function Refs({ word, refs, stack, short, onNavigate }: { word: string; refs: PrRef[]; stack: Stack; short?: boolean; onNavigate: (pr: number) => void }) {
  if (!refs.length) return null;
  return (
    <span className="ref-group">
      <span className="ref-word">{word}</span>
      {refs.map((r) => (
        <RefChip key={r.number} r={r} stack={stack} short={short} onNavigate={onNavigate} />
      ))}
    </span>
  );
}

/** A description's first line, without its Markdown: what the folded one says. */
const firstLine = (body: string) =>
  (body.split('\n').find((l) => l.trim() && !/^\s*(#+|<!--|!\[|---|\|)/.test(l)) ?? '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^[\s>*+-]+|[*_`]/g, '')
    .trim();

/** The description, read in place: its first screen, and the rest a tap away. */
export function Description({ body, image, resolveHref, empty = 'No description on GitHub.' }: { body: string; image: ImageUrl; resolveHref?: (href: string) => string | null; empty?: string }) {
  const [all, setAll] = useState(false);
  const long = body.length > 900 || body.split('\n').length > 18;
  if (!body.trim()) return <p className="hint">{empty}</p>;
  return (
    <div className="ctx-desc-wrap">
      <div className={`ctx-desc ${long && !all ? 'clamped' : ''}`}>
        <GitHubText text={body} image={image} resolveHref={resolveHref} />
      </div>
      {long && (
        <button className="btn ghost small ctx-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show less' : 'Read the whole description'}
        </button>
      )}
    </div>
  );
}

/** Who opened it and when, on a desktop's header line; when it last changed is the tooltip. */
export function OpenedBy({ ctx, fallback }: { ctx: LayerContext | null; fallback: string | null }) {
  const g = ctx?.github;
  const who = g ? g.author.login : (fallback ?? '');
  if (!known(who) && !g?.createdAt) return null;
  return (
    <span className="opened-by" title={g?.updatedAt ? `Updated ${stamp(ms(g.updatedAt))}` : undefined}>
      {known(who) ? commenter(who) : 'Opened'}
      {g?.createdAt ? `${known(who) ? ' opened it' : ''} ${dayOf(g.createdAt)}` : ''}
    </span>
  );
}

/**
 * The top of a layer: who opened it and when, what it closes and names, its labels, then its
 * description. Where it sits in the stack is the column of labels' beside it (a phone's strip).
 */
export function ContextCard({
  stack,
  layer,
  ctx,
  failure,
  image,
  narrow,
  open,
  onOpen,
  onNavigate,
  onTalk,
}: {
  stack: Stack;
  layer: Layer;
  ctx: LayerContext | null;
  /** Why GitHub's half couldn't be read, with Try again. */
  failure?: React.ReactNode;
  image: ImageUrl;
  narrow: boolean;
  /** Over a diff, whether its description is unfolded: the page keeps it, since another tab takes this card away. */
  open: boolean;
  onOpen: (open: boolean) => void;
  onNavigate: (pr: number) => void;
  onTalk: () => void;
}) {
  const g = ctx?.github;
  const closes = g?.refs.filter((r) => r.closes) ?? [];
  const stackRefs = g?.refs.filter((r) => !r.closes && r.kind === 'pr' && stack.layers.some((l) => l.pr === r.number)) ?? [];
  const other = g?.refs.filter((r) => !r.closes && !stackRefs.includes(r)) ?? [];
  const said = g ? g.comments + g.threads.total + g.reviews.length : 0;
  const refs = (closes.length > 0 || stackRefs.length > 0 || other.length > 0) && (
    <div className="ctx-refs">
      <Refs word="Closes" refs={closes} stack={stack} onNavigate={onNavigate} />
      <Refs word="Names in this stack" refs={stackRefs} stack={stack} short={stackRefs.length > 3} onNavigate={onNavigate} />
      <Refs word="Mentions" refs={other} stack={stack} onNavigate={onNavigate} />
    </div>
  );
  const labels = g?.labels.map((l) => (
    <span key={l.name} className="gh-label" style={{ '--label': `#${l.color}` } as React.CSSProperties}>
      {l.name}
    </span>
  ));
  // Over a diff: its first line, which opens the rest and what it closes. Who and when are in the header, what was said has its tab.
  if (!narrow) {
    const body = g?.body.trim() ?? '';
    if (!failure && !body && !refs && !labels?.length) return null;
    return (
      <section className="ctx-card" aria-label="About this pull request">
        {failure}
        {(body || refs || !!labels?.length) && (
          <button className="ctx-line" aria-expanded={open} onClick={() => onOpen(!open)} title={open ? 'Hide the description' : 'Read the description'}>
            <span className="fold-mark" aria-hidden>
              <Icon name="chevron-down" size={12} />
            </span>
            <span className="ellipsis">{open ? 'Description' : firstLine(body) || (closes.length ? `Closes ${closes.map((r) => `#${r.number}`).join(', ')}` : 'Links and labels')}</span>
          </button>
        )}
        {open && (
          <div className="ctx-open">
            {body && <Description key={layer.pr} body={g!.body} image={image} />}
            {!!labels?.length && <div className="ctx-labels">{labels}</div>}
            {refs}
          </div>
        )}
      </section>
    );
  }
  return (
    <section className="ctx-card narrow" aria-label="About this pull request">
        {g ? (
          <p className="ctx-meta">
            {known(g.author.login) && (
              <>
                <span className="avatar" aria-hidden>
                  {commenter(g.author.login).slice(0, 1).toUpperCase()}
                </span>
                <b>{commenter(g.author.login)}</b>
              </>
            )}
            {g.createdAt && (
              <span>
                {known(g.author.login) ? 'opened it' : 'Opened'} <Time iso={g.createdAt} text={dayOf(g.createdAt)} /> <span className="faint">({span(g.createdAt)})</span>
              </span>
            )}
            {g.updatedAt && (
              <span className={g.createdAt ? 'then faint' : 'faint'}>
                {g.createdAt ? 'updated' : 'Updated'} <Time iso={g.updatedAt} />
              </span>
            )}
            {g.draft && <span className="glance-pill warn">Draft</span>}
            {labels}
            <span className="spacer" />
            {said > 0 && (
              <button className="btn ghost small" onClick={onTalk} title="What was said on it">
                <Icon name="chat" size={14} /> {`${g.comments} comment${g.comments === 1 ? '' : 's'}${g.threads.total ? ` · ${g.threads.open} of ${g.threads.total} threads open` : ''}${g.reviews.length ? ` · ${g.reviews.length} review${g.reviews.length === 1 ? '' : 's'}` : ''}`}
              </button>
            )}
          </p>
        ) : failure ? null : (
          <p className="ctx-meta hint">{ctx ? 'GitHub had nothing to say about it.' : 'Reading it on GitHub…'}</p>
        )}
        {failure}
        {refs}
        {g?.body.trim() && <Description key={layer.pr} body={g.body} image={image} />}
    </section>
  );
}

function Who({ name, bot }: { name: string | null; bot?: boolean }) {
  if (!name) return null;
  return (
    <span className="who">
      {commenter(name)}
      {bot && <span className="bot-tag">bot</span>}
    </span>
  );
}

function Thread({ t, image }: { t: ReviewThread; image: ImageUrl }) {
  const [open, setOpen] = useState(!t.resolved);
  const first = t.comments[0];
  return (
    <li className={`talk-item thread ${t.resolved ? 'resolved' : 'unresolved'}`}>
      <button className="talk-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`thread-state ${t.resolved ? 'ok' : 'open'}`}>{t.resolved ? 'Resolved' : 'Open'}</span>
        {t.path && (
          <span className="mono path">
            {t.path}
            {t.line ? `:${t.startLine && t.startLine < t.line ? `${t.startLine}–` : ''}${t.line}` : ''}
          </span>
        )}
        {t.outdated && <span className="hint">outdated</span>}
        <span className="spacer" />
        {first && <Who name={first.author} bot={first.bot} />}
        {first && <Time iso={first.at} />}
        <span className="hint">{t.comments.length > 1 ? `${t.comments.length} comments` : ''}</span>
      </button>
      {open &&
        t.comments.map((c, i) => (
          <div className="talk-comment" key={i}>
            {i > 0 && (
              <p className="talk-by">
                <Who name={c.author} bot={c.bot} /> <Time iso={c.at} />
              </p>
            )}
            <GitHubText text={c.body} image={image} />
          </div>
        ))}
      {open && first?.url && (
        <a className="btn ghost small" href={first.url} target="_blank" rel="noreferrer">
          Reply on GitHub <Icon name="external" size={12} />
        </a>
      )}
    </li>
  );
}

/** A bot's comment, folded to its first line: deployments and trial notices shouldn't drown the people. */
function BotBody({ body, image }: { body: string; image: ImageUrl }) {
  const [open, setOpen] = useState(false);
  const first = body.replace(/<[^>]+>/g, ' ').replace(/[#*_`>|[\]()!-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);
  return open ? (
    <>
      <GitHubText text={body} image={image} />
      <button className="btn ghost small" onClick={() => setOpen(false)}>
        Fold it
      </button>
    </>
  ) : (
    <button className="bot-line" onClick={() => setOpen(true)} title="Show the whole comment">
      {first || 'Show the comment'}
    </button>
  );
}

/** What people and bots said on the PR, under why it couldn't be read when it couldn't (and what was read before, if anything was). */
export function Conversation({ ctx, image, failure }: { ctx: LayerContext | null; image: ImageUrl; failure?: React.ReactNode }) {
  return (
    <>
      {failure}
      {(ctx?.github || !failure) && <ConversationBody ctx={ctx} image={image} />}
    </>
  );
}

/** What people and bots said on the PR: its comments and reviews in order, and its threads on lines, open ones first. */
function ConversationBody({ ctx, image }: { ctx: LayerContext | null; image: ImageUrl }) {
  const g = ctx?.github;
  if (!ctx) return <p className="panel-msg">Reading the conversation on GitHub…</p>;
  if (!g) return <p className="panel-msg">GitHub has nothing on this pull request.</p>;
  const said = ctx.events
    .filter((e) => e.source === 'github' && (e.kind === 'comment' || (e.kind === 'review' && (e.body.trim() || e.state !== 'COMMENTED'))))
    .toSorted((a, b) => Number(a.bot) - Number(b.bot));
  const threads = g.discussions.toSorted((a, b) => Number(a.resolved) - Number(b.resolved));
  if (!said.length && !threads.length) return <p className="panel-msg">Nobody has commented on it on GitHub yet.</p>;
  return (
    <div className="talk">
      {g.reviews.length > 0 && (
        <p className="talk-reviews">
          {g.reviews.map((r) => (
            <span key={r.who} className={`glance-pill ${r.state === 'APPROVED' ? 'ok' : r.state === 'CHANGES_REQUESTED' ? 'bad' : ''}`}>
              {commenter(r.who)} {r.state === 'APPROVED' ? 'approved' : r.state === 'CHANGES_REQUESTED' ? 'requested changes' : 'commented'}
            </span>
          ))}
        </p>
      )}
      {threads.length > 0 && (
        <>
          <h3 className="card-label">
            Threads on its lines · {g.threads.open} open of {g.threads.total}
          </h3>
          <ul className="talk-list">
            {threads.map((t) => (
              <Thread key={t.id} t={t} image={image} />
            ))}
          </ul>
        </>
      )}
      {said.length > 0 && (
        <>
          <h3 className="card-label">Comments and reviews · {said.length}</h3>
          <ul className="talk-list">
            {said.map((e, i) => (
              <li key={i} className={`talk-item ${e.bot ? 'bot' : ''}`}>
                <p className="talk-by">
                  <Who name={e.who} bot={e.bot} />
                  {e.kind === 'review' && <span className={`glance-pill ${e.state === 'APPROVED' ? 'ok' : e.state === 'CHANGES_REQUESTED' ? 'bad' : ''}`}>{e.text}</span>}
                  <Time iso={e.at} />
                  <span className="spacer" />
                  {e.url && (
                    <a className="crumb-link" href={e.url} target="_blank" rel="noreferrer" title="Open on GitHub">
                      <Icon name="external" size={12} />
                    </a>
                  )}
                </p>
                {e.body.trim() && (e.bot ? <BotBody body={e.body} image={image} /> : <GitHubText text={e.body} image={image} />)}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

const KIND_ICON: Record<ContextEvent['kind'], Parameters<typeof Icon>[0]['name']> = {
  comment: 'chat',
  review: 'check',
  commit: 'diff',
  'force-push': 'reload',
  ready: 'flag',
  draft: 'pull-draft',
  base: 'branch',
  merged: 'merge',
  closed: 'close',
  reopened: 'pull',
  renamed: 'edit',
  mention: 'pull',
  revision: 'view',
  finding: 'flag',
  dispatch: 'send',
  decision: 'pin',
};

/** Everything that happened to the layer, under why it couldn't be read when it couldn't. */
export function History({ ctx, stack, onNavigate, failure }: { ctx: LayerContext | null; stack: Stack; onNavigate: (pr: number) => void; failure?: React.ReactNode }) {
  return (
    <>
      {failure}
      {(ctx || !failure) && <HistoryBody ctx={ctx} stack={stack} onNavigate={onNavigate} />}
    </>
  );
}

/** Everything that happened to the layer, on GitHub and in Review, newest day first. */
function HistoryBody({ ctx, stack, onNavigate }: { ctx: LayerContext | null; stack: Stack; onNavigate: (pr: number) => void }) {
  const [quiet, setQuiet] = useState(true);
  if (!ctx) return <p className="panel-msg">Reading its history…</p>;
  // Mentions from the other layers of the stack are the stack talking to itself: folded unless asked for.
  const inStack = (e: ContextEvent) => e.kind === 'mention' && e.ref?.kind === 'pr' && stack.layers.some((l) => l.pr === e.ref!.number);
  const hidden = ctx.events.filter(inStack).length;
  const shown = ctx.events.filter((e) => !quiet || !inStack(e));
  const days = new Map<string, ContextEvent[]>();
  for (const e of shown.toReversed()) {
    const d = dayOf(e.at);
    days.set(d, [...(days.get(d) ?? []), e]);
  }
  return (
    <div className="history">
      <p className="history-bar hint">
        {ctx.events.length} {ctx.events.length === 1 ? 'event' : 'events'}{ctx.github?.earlier ? `, and ${ctx.github.earlier} older ones only GitHub shows` : ''}
        <span className="spacer" />
        {hidden > 0 && (
          <button className="btn ghost small" onClick={() => setQuiet(!quiet)}>
            {quiet ? `Show ${hidden} mention${hidden === 1 ? '' : 's'} from this stack` : 'Hide mentions from this stack'}
          </button>
        )}
      </p>
      {[...days].map(([d, es]) => (
        <section key={d} className="history-day">
          <h3 className="card-label">{d}</h3>
          <ol>
            {es.map((e, i) => {
              const layer = e.ref?.kind === 'pr' ? stack.layers.find((l) => l.pr === e.ref!.number) : undefined;
              return (
                <li key={i} className={`history-item src-${e.source} k-${e.kind}`}>
                  <span className="history-icon" aria-hidden>
                    <Icon name={KIND_ICON[e.kind]} size={13} />
                  </span>
                  <span className="history-text">
                    {e.who && <Who name={e.who} bot={e.bot} />} {e.text}
                    {layer && (
                      <button className="ref-chip in-stack" onClick={() => onNavigate(layer.pr)}>
                        <span className="role-chip">{layer.role || `#${layer.pr}`}</span>
                      </button>
                    )}
                    {e.source === 'review' && <span className="src-tag">Review</span>}
                    {e.body.trim() && e.kind !== 'comment' && e.kind !== 'review' && <span className="history-body">{e.body.trim().split('\n')[0].slice(0, 160)}</span>}
                  </span>
                  <span className="history-when faint">
                    <Time iso={e.at} text={clock(ms(e.at))} />
                  </span>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}

const lines = (l: Layer) => (l.current ? l.current.additions + l.current.deletions : 0);

/** Who started each stack, once read: it never changes, so its page has it at once when you come back. */
const starters = new Map<string, { pr: number; who: string; at: string }>();

/**
 * The top of a stack: what it's for (the plan, or its first PR's description), who started it and
 * when, and how big it is.
 */
export function StackAbout({ api, stack, plan, image, onPlan, narrow, onMerge, children }: { api: ReviewApi; stack: Stack; plan: string | null; image: ImageUrl; onPlan: () => void; narrow: boolean; /** Merge the stack, beside how far it is. */ onMerge?: () => void; /** What to do next, under how far it is and over what it's for. */ children?: ReactNode }) {
  const root = stack.layers[0];
  const [started, setStarted] = useState(() => starters.get(stack.id) ?? null);
  // Nobody can say who: its line gives its place up.
  const [unknown, setUnknown] = useState(false);
  useEffect(() => {
    if (!root || started?.pr === root.pr) return;
    let live = true;
    api.context(stack.id, root.pr).then(
      (c) => {
        const by = c.github?.createdAt && known(c.github.author.login) ? { pr: root.pr, who: c.github.author.login, at: c.github.createdAt } : null;
        if (by) starters.set(stack.id, by);
        if (!live) return;
        if (by) setStarted(by);
        else setUnknown(true);
      },
      () => live && setUnknown(true),
    );
    return () => {
      live = false;
    };
  }, [stack.id, root?.pr]);
  const files = stack.layers.reduce((n, l) => n + (l.current?.files ?? 0), 0);
  const add = stack.layers.reduce((n, l) => n + (l.current?.additions ?? 0), 0);
  const del = stack.layers.reduce((n, l) => n + (l.current?.deletions ?? 0), 0);
  const reviewed = stack.layers.filter((l) => l.status === 'approved' || l.status === 'merged').length;
  const merged = stack.layers.filter((l) => l.status === 'merged').length;
  const purpose = (plan ?? '').replace(/^\(No plan file; this is the root PR's description\.\)\n/, '');
  return (
    <section className="stack-about" aria-label="About this stack">
      <p className="ctx-meta">
        {/* Its place is kept while it's read, so nothing under it moves when it comes. */}
        {!started && !unknown && (
          <>
            <span className="avatar unread" aria-hidden />
            <span className="started unread" aria-hidden>
              <b>someone</b> <span>started it {dayOf(new Date().toISOString())} (yesterday)</span>
            </span>
          </>
        )}
        {started && (
          <>
            <span className="avatar" aria-hidden>
              {commenter(started.who).slice(0, 1).toUpperCase()}
            </span>
            <span className="started">
              <b title={commenter(started.who)}>{commenter(started.who)}</b>{' '}
              <span>
                started it <Time iso={started.at} text={dayOf(started.at)} /> <span className="faint">({span(started.at)})</span>
              </span>
            </span>
          </>
        )}
        <span className={started || !unknown ? 'then' : undefined}>
          {files} files <span className="add-n">+{add.toLocaleString()}</span> <span className="del-n">−{del.toLocaleString()}</span>
        </span>
        <span className="then">
          {reviewed} of {stack.layers.length} reviewed
          {/* A phone's header has no room for it. */}
          {narrow && merged > 0 && `, ${merged} merged`}
        </span>
        {onMerge && (
          <button type="button" className="btn small ghost merge-all" onClick={onMerge}>
            Merge the stack…
          </button>
        )}
      </p>
      {children}
      {purpose.trim() && (
        <div className="stack-purpose" title={stack.planPath ? `From ${stack.planPath.split('/').pop()}` : `From ${root.role || `#${root.pr}`}'s description`}>
          <Description body={purpose} image={image} resolveHref={stack.planPath ? webHref : undefined} />
          {stack.planPath && (
            <button className="btn ghost small" onClick={onPlan}>
              Open the plan
            </button>
          )}
        </div>
      )}
    </section>
  );
}
