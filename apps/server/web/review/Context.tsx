// A layer beyond its diff, so deciding on it never needs GitHub: who opened it, when and why,
// where it sits in the stack, what was said on it, and what happened to it.
import { useEffect, useState } from 'react';
import { toneOf, type ContextEvent, type ReviewApi, type Layer, type LayerContext, type PrRef, type ReviewThread, type Stack } from '../reviewApi.ts';
import { Icon } from '../icons.tsx';
import { dayYear, stamp } from '../dates.ts';
import { age } from '../agents.ts';
import { commenter, GitHubText, type ImageUrl } from './GitHubText.tsx';
import { Dot, layerLine } from './Spine.tsx';

const ms = (iso: string) => Date.parse(iso);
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

/** The layer under this one and the ones on it: the path to the trunk, and what's built on top. */
export function neighbours(stack: Stack, layer: Layer) {
  const byHead = new Map(stack.layers.map((l) => [l.headRef, l]));
  const below: Layer[] = [];
  for (let l = byHead.get(layer.baseRef); l && !below.includes(l); l = byHead.get(l.baseRef)) below.push(l);
  const above = stack.layers.filter((l) => l.baseRef === layer.headRef && l.pr !== layer.pr);
  const after: Layer[] = [];
  const walk = (l: Layer) => stack.layers.filter((x) => x.baseRef === l.headRef).forEach((x) => (after.push(x), walk(x)));
  above.forEach(walk);
  return { below, above, after };
}

function PositionRow({ l, on, onNavigate }: { l: Layer; on?: boolean; onNavigate: (pr: number) => void }) {
  return (
    <li>
      <button className={`pos-row ${on ? 'on' : ''}`} aria-current={on ? 'page' : undefined} onClick={() => onNavigate(l.pr)} disabled={on}>
        <Dot tone={toneOf(l.status)} size="sm" />
        <span className="role-chip">{l.role || `#${l.pr}`}</span>
        <span className="pos-text">
          <span className="t">{l.title}</span>
          <span className="sub">{on ? 'You are here' : layerLine(l)}</span>
        </span>
      </button>
    </li>
  );
}

/** Where the layer sits: the trunk at the top, as the spine draws it, then what merges first, this one, and what's built on it. */
export function StackPosition({ stack, layer, onNavigate }: { stack: Stack; layer: Layer; onNavigate: (pr: number) => void }) {
  const { below, above, after } = neighbours(stack, layer);
  const under = below[0];
  const more = below.length - 1;
  const later = after.length - above.length;
  const order = stack.layers.filter((l) => l.state !== 'closed');
  const at = order.findIndex((l) => l.pr === layer.pr);
  return (
    <aside className="stack-pos" aria-label="Where this layer sits in the stack">
      <p className="card-label">
        In the stack{at >= 0 ? ` · ${at + 1} of ${order.length}` : ''}
      </p>
      <ol>
        <li className="pos-trunk">
          <Icon name="branch" size={13} /> <span className="mono">{stack.trunk}</span>
          {more > 0 && <span className="hint">{` · ${more} layer${more === 1 ? '' : 's'} merge before ${under.role || `#${under.pr}`}`}</span>}
        </li>
        {under && <PositionRow l={under} onNavigate={onNavigate} />}
        <PositionRow l={layer} on onNavigate={onNavigate} />
        {above.map((l) => (
          <PositionRow key={l.pr} l={l} onNavigate={onNavigate} />
        ))}
        {later > 0 && <li className="pos-more hint">{`${later} more built on ${above.length === 1 ? above[0].role || `#${above[0].pr}` : 'those'}`}</li>}
        {!above.length && <li className="pos-more hint">Nothing is built on it</li>}
      </ol>
    </aside>
  );
}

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

/** The description, read in place: its first screen, and the rest a tap away. */
export function Description({ body, image, empty = 'No description on GitHub.' }: { body: string; image: ImageUrl; empty?: string }) {
  const [all, setAll] = useState(false);
  const long = body.length > 900 || body.split('\n').length > 18;
  if (!body.trim()) return <p className="hint">{empty}</p>;
  return (
    <div className="ctx-desc-wrap">
      <div className={`ctx-desc ${long && !all ? 'clamped' : ''}`}>
        <GitHubText text={body} image={image} />
      </div>
      {long && (
        <button className="btn ghost small ctx-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show less' : 'Read the whole description'}
        </button>
      )}
    </div>
  );
}

/**
 * The top of a layer: who opened it and when, what it closes and names, its labels, then its
 * description, with where it sits in the stack beside it.
 */
export function ContextCard({
  stack,
  layer,
  ctx,
  failure,
  image,
  narrow,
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
  onNavigate: (pr: number) => void;
  onTalk: () => void;
}) {
  const g = ctx?.github;
  const closes = g?.refs.filter((r) => r.closes) ?? [];
  const stackRefs = g?.refs.filter((r) => !r.closes && r.kind === 'pr' && stack.layers.some((l) => l.pr === r.number)) ?? [];
  const other = g?.refs.filter((r) => !r.closes && !stackRefs.includes(r)) ?? [];
  const said = g ? g.comments + g.threads.total + g.reviews.length : 0;
  return (
    <section className={`ctx-card ${narrow ? 'narrow' : ''}`} aria-label="About this pull request">
        {g ? (
          <p className="ctx-meta">
            <span className="avatar" aria-hidden>
              {commenter(g.author.login).slice(0, 1).toUpperCase()}
            </span>
            <b>{commenter(g.author.login)}</b>
            <span>
              opened it <Time iso={g.createdAt} text={dayOf(g.createdAt)} /> <span className="faint">({span(g.createdAt)})</span>
            </span>
            <span className="faint">
              · updated <Time iso={g.updatedAt} />
            </span>
            {g.draft && <span className="glance-pill warn">Draft</span>}
            {g.labels.map((l) => (
              <span key={l.name} className="gh-label" style={{ '--label': `#${l.color}` } as React.CSSProperties}>
                {l.name}
              </span>
            ))}
            <span className="spacer" />
            <button className="btn ghost small" onClick={onTalk} title="What was said on it">
              <Icon name="chat" size={14} /> {said ? `${g.comments} comment${g.comments === 1 ? '' : 's'}${g.threads.total ? ` · ${g.threads.open} of ${g.threads.total} threads open` : ''}${g.reviews.length ? ` · ${g.reviews.length} review${g.reviews.length === 1 ? '' : 's'}` : ''}` : 'No comments on GitHub'}
            </button>
          </p>
        ) : failure ? null : (
          <p className="ctx-meta hint">{ctx ? 'GitHub had nothing to say about it.' : 'Reading it on GitHub…'}</p>
        )}
        {failure}
        {(closes.length > 0 || stackRefs.length > 0 || other.length > 0) && (
          <div className="ctx-refs">
            {closes.length > 0 && (
              <span className="ref-group">
                <span className="ref-word">Closes</span>
                {closes.map((r) => (
                  <RefChip key={r.number} r={r} stack={stack} onNavigate={onNavigate} />
                ))}
              </span>
            )}
            {stackRefs.length > 0 && (
              <span className="ref-group">
                <span className="ref-word">Names in this stack</span>
                {stackRefs.map((r) => (
                  <RefChip key={r.number} r={r} stack={stack} short={stackRefs.length > 3} onNavigate={onNavigate} />
                ))}
              </span>
            )}
            {other.length > 0 && (
              <span className="ref-group">
                <span className="ref-word">Mentions</span>
                {other.map((r) => (
                  <RefChip key={r.number} r={r} stack={stack} onNavigate={onNavigate} />
                ))}
              </span>
            )}
          </div>
        )}
        {g && <Description key={layer.pr} body={g.body} image={image} />}
      {stack.layers.length > 1 && <StackPosition stack={stack} layer={layer} onNavigate={onNavigate} />}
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
        {ctx.events.length} events{ctx.github?.earlier ? `, and ${ctx.github.earlier} older ones only GitHub shows` : ''}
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
                    <Time iso={e.at} text={new Date(ms(e.at)).toTimeString().slice(0, 5)} />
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

/**
 * The top of a stack: what it's for (the plan, or its first PR's description), who started it and
 * when, how big it is, and a strip of its layers in merge order, each as wide as its change and
 * the colour of where it stands.
 */
export function StackAbout({ api, stack, plan, image, onOpen, onPlan }: { api: ReviewApi; stack: Stack; plan: string | null; image: ImageUrl; onOpen: (pr: number) => void; onPlan: () => void }) {
  const root = stack.layers[0];
  const [started, setStarted] = useState<{ pr: number; who: string; at: string } | null>(null);
  useEffect(() => {
    if (!root || started?.pr === root.pr) return;
    let live = true;
    api.context(stack.id, root.pr).then(
      (c) => live && c.github && setStarted({ pr: root.pr, who: c.github.author.login, at: c.github.createdAt }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [stack.id, root?.pr]);
  const files = stack.layers.reduce((n, l) => n + (l.current?.files ?? 0), 0);
  const add = stack.layers.reduce((n, l) => n + (l.current?.additions ?? 0), 0);
  const del = stack.layers.reduce((n, l) => n + (l.current?.deletions ?? 0), 0);
  const merged = stack.layers.filter((l) => l.status === 'merged').length;
  const reviewed = stack.layers.filter((l) => l.status === 'approved' || l.status === 'merged').length;
  const purpose = (plan ?? '').replace(/^\(No plan file; this is the root PR's description\.\)\n/, '');
  const biggest = Math.max(1, ...stack.layers.map(lines));
  return (
    <section className="stack-about" aria-label="About this stack">
      <p className="ctx-meta">
        {started && (
          <>
            <span className="avatar" aria-hidden>
              {commenter(started.who).slice(0, 1).toUpperCase()}
            </span>
            <span>
              <b>{commenter(started.who)}</b> started it <Time iso={started.at} text={dayOf(started.at)} /> <span className="faint">({span(started.at)})</span>
            </span>
            <span className="faint">·</span>
          </>
        )}
        <span>
          {stack.layers.length} layer{stack.layers.length === 1 ? '' : 's'} into <span className="mono">{stack.trunk}</span>
        </span>
        <span className="faint">·</span>
        <span>
          {files} files <span className="add-n">+{add.toLocaleString()}</span> <span className="del-n">−{del.toLocaleString()}</span>
        </span>
        <span className="faint">·</span>
        <span>
          {reviewed} of {stack.layers.length} reviewed, {merged} merged
        </span>
      </p>
      <ol className="stack-strip" aria-label="The layers in merge order, each as wide as its change">
        {stack.layers.map((l) => (
          <li key={l.pr} style={{ flexGrow: 3 + Math.round(Math.sqrt(lines(l) / biggest) * 9) }}>
            <button className={`strip-seg ${toneOf(l.status)}`} onClick={() => onOpen(l.pr)} title={`${l.role || `#${l.pr}`} · ${l.title} · ${layerLine(l)}${l.current ? ` · +${l.current.additions} −${l.current.deletions}` : ''}`}>
              <span className="mono">{l.role || `#${l.pr}`}</span>
            </button>
          </li>
        ))}
      </ol>
      {purpose.trim() && (
        <div className="stack-purpose">
          <p className="card-label">
            What it's for <span className="purpose-src">· {stack.planPath ? `from ${stack.planPath.split('/').pop()}` : `from ${root.role || `#${root.pr}`}'s description`}</span>
          </p>
          <Description body={purpose} image={image} />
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
