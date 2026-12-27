// What a review stack looks like now: every layer's status, its gates to merging, who
// owns it and what's in flight. Pure: buildStackView takes the stack's rows (as the
// database has them), the sessions and GitHub's stacks (as last fetched), and derives
// the view; ReviewService.view() reads those and calls it. The mappers from stored rows
// to their views live here too, so this module needs nothing from the service.
import type { ReviewDecision, ReviewDispatch, ReviewFinding, ReviewLayer, ReviewRevision, ReviewStack } from '../../generated/prisma/client.ts';
import type { Checks, MergeMethod, NativeStack } from './gh.ts';
import type { Verdict } from './reviewer.ts';
import type { DispatchView, Gate, LayerStatus, LayerView, Owner, RevView, SessionLite, StackView } from './service.ts';
import { resolveSession } from './owners.ts';
import { fromFork, titleRole } from './stack.ts';
import { jobSession, madeByUnknown, saysOf, SENDER_UNKNOWN } from '../envelope.ts';
import { namedSession } from '../names.ts';

export const OPEN_FINDING = ['open', 'sent'];
export const ACTIVE_DISPATCH = ['sent', 'working'];
/** A layer as the gates name it: its role (from you, the plan or its title), else its number. */
const name = (l: { role: string; title: string; pr: number }) => l.role || titleRole(l.title) || `#${l.pr}`;
/** A layer as the messages to the agent and the reviewer name it: its role (yours, the plan's or its title's) and number. */
export const label = (l: { role: string; pr: number; title?: string }) => {
  const role = l.role || (l.title ? titleRole(l.title) : '');
  return role ? `${role} #${l.pr}` : `#${l.pr}`;
};

export const sourceOf = (s: ReviewStack): StackView['source'] => (s.source === 'manual' || s.source === 'native' ? s.source : 'tree');

export function checksOf(l: ReviewLayer): Checks {
  try {
    const c = JSON.parse(l.checksJson) as Checks;
    return { pass: c.pass ?? 0, fail: c.fail ?? 0, pending: c.pending ?? 0, failing: c.failing ?? [] };
  } catch {
    return { pass: 0, fail: 0, pending: 0, failing: [] };
  }
}

/** A revision's stored verdict; one that doesn't parse (a reviewer's malformed answer) is none. */
export function verdictOf(r: { verdictJson: string | null } | null | undefined): Verdict | null {
  try {
    return r?.verdictJson ? (JSON.parse(r.verdictJson) as Verdict) : null;
  } catch {
    return null;
  }
}

/**
 * A revision's change id ("2.…", ReviewService.changeId) says every character was compared. One
 * without it is from an older ah, whose ids read past whitespace: it proves nothing.
 */
const heldToEveryCharacter = (id: string) => id.startsWith('2.');

/** Whether two revisions of a layer are one change: the same commits, or ones found the same to the character. */
export const sameChangeAs = (a: ReviewRevision, b: ReviewRevision) => a.id === b.id || (a.patchId === b.patchId && heldToEveryCharacter(a.patchId));

/** Of the open layers' reviewed and current revisions, the ones an older ah compared: the reviewed first, for the current to be compared with. */
export function readLoosely(layers: ReviewLayer[], revs: ReviewRevision[]): ReviewRevision[] {
  const old = new Map(revs.filter((r) => !heldToEveryCharacter(r.patchId)).map((r) => [r.id, r]));
  const open = old.size ? layers.filter((l) => l.state === 'open' || l.state === 'skipped') : [];
  return [...new Set(open.flatMap((l) => [l.reviewedRevId, l.currentRevId]))].flatMap((id) => old.get(id ?? 0) ?? []);
}

export function revView(r: ReviewRevision | undefined | null): RevView | null {
  if (!r) return null;
  const verdict = verdictOf(r);
  return { id: r.id, baseSha: r.baseSha, headSha: r.headSha, patchId: r.patchId, files: r.files, additions: r.additions, deletions: r.deletions, summary: r.summary, verdict };
}

/**
 * How a stack's open layers would become a stack on GitHub: all of them, in
 * order, each based on the one before; or, when its bottom layers already are
 * the top of one, the rest on top of that.
 */
export function linkPlan(layers: Pick<LayerView, 'pr' | 'role' | 'state' | 'headRef' | 'baseRef' | 'ghStack'>[], natives: NativeStack[]): StackView['link'] {
  const open = layers.filter((l) => l.state === 'open' || l.state === 'skipped');
  const no = (why: string) => ({ ok: false, prs: [], onto: null, why });
  const stacks = [...new Set(open.map((l) => l.ghStack).filter((n): n is number => n !== null))];
  if (stacks.length === 1 && open.every((l) => l.ghStack === stacks[0])) return null;
  if (open.length < 2) return null;
  if (stacks.length > 1) return no(`its pull requests are in ${stacks.length} stacks on GitHub`);
  const inStack = open.filter((l) => l.ghStack !== null).length;
  if (open.slice(0, inStack).some((l) => l.ghStack === null)) return no('only its bottom layers can already be a stack on GitHub');
  const ns = stacks.length ? natives.find((n) => n.number === stacks[0]) : undefined;
  if (stacks.length && ns && ns.prs.filter((p) => p.open).at(-1)?.number !== open[inStack - 1].pr) return no(`stack #${stacks[0]} on GitHub goes on past #${open[inStack - 1].pr}`);
  for (let i = Math.max(1, inStack); i < open.length; i++) {
    if (open[i].baseRef !== open[i - 1].headRef) return no(`#${open[i].pr} isn't built on #${open[i - 1].pr}, the layer before it`);
  }
  const rest = open.slice(inStack);
  const skipped = rest.find((l) => l.state === 'skipped');
  if (skipped) return no(`#${skipped.pr} is skipped here`);
  return { ok: true, prs: rest.map((l) => l.pr), onto: stacks[0] ?? null, why: null };
}

/** Who said something in a review (`callerTag`), as its lists name them. */
export function whoSaid(by: string, sessions: readonly SessionLite[]): string {
  const uid = jobSession(by);
  return uid ? namedSession(sessions.find((x) => x.uid === uid)?.title, uid) : madeByUnknown(by) ? SENDER_UNKNOWN : 'You';
}

/** A stack's rows, as the database has them. */
export type StackRows = { layers: ReviewLayer[]; revs: ReviewRevision[]; findings: ReviewFinding[]; dispatches: ReviewDispatch[]; decisions: ReviewDecision[] };

/** What else a view shows: the sessions that could own it, GitHub's stacks, the repo's merge methods, a sync in flight. */
export type StackContext = { sessions: readonly SessionLite[]; /** Where each message under way is, by its dispatch (ReviewDeps.messageAt). */ messages?: ReadonlyMap<number, 'queued' | 'delivered' | null>; natives: NativeStack[]; methods: MergeMethod[]; syncing: boolean; /** Why a layer's running merge can't be read about, if it can't. */ mergeUnread?: (pr: number) => string | undefined };

/**
 * What a fix is compared with where you have reviewed nothing of its layer: the revision the last
 * words about it were sent at, until what they carried is settled. It's nobody's review.
 * `dispatches` newest first.
 */
export function sentAt(pr: number, dispatches: ReviewDispatch[], findings: ReviewFinding[]): number | null {
  const sent = findings.filter((f) => f.ownerPr === pr && f.state === 'sent');
  const d = dispatches.find((x) => x.pr === pr && x.kind !== 'merge');
  if (d && (sent.some((f) => f.dispatchId === d.id) || !findings.some((f) => f.dispatchId === d.id))) return d.fromRevId;
  // Sent in a comment on GitHub, which leaves no dispatch.
  return Math.max(0, ...sent.map((f) => f.stateRevId ?? 0)) || null;
}

/** `rows.layers` in position order and `rows.dispatches` newest first, as ReviewService reads them. */
export function buildStackView(s: ReviewStack, rows: StackRows, ctx: StackContext): StackView {
  const { layers, revs, findings, dispatches, decisions } = rows;
  const { sessions, natives } = ctx;
  const revById = new Map(revs.map((r) => [r.id, r]));
  const ownerOf = (uid: string | null, key: string | null): Owner => {
    if (!uid && !key) return null;
    const sess = resolveSession(sessions, key, uid);
    return sess ? { uid: sess.uid, key: sess.key, title: sess.title, agent: sess.agent, status: sess.status, live: sess.live, branch: sess.branch } : { uid: uid ?? '', key: key ?? '', title: 'Ended session', agent: null, status: 'ended', live: false, branch: null };
  };
  // Where a sent message is, by the message itself: never "working" while it waits in the queue.
  const underWay = (d: ReviewDispatch): Pick<DispatchView, 'phase' | 'asks'> => {
    if (!ACTIVE_DISPATCH.includes(d.state) || !ctx.messages?.has(d.id)) return {};
    const to = resolveSession(sessions, d.targetKey, d.targetUid);
    const at = ctx.messages.get(d.id);
    return { phase: at === 'queued' ? 'queued' : d.state === 'working' ? 'working' : (at ?? 'queued'), ...(to?.live && to.status === 'waiting' ? { asks: true as const } : {}) };
  };
  const firstOpen = layers.find((l) => l.state === 'open')?.pr ?? null;
  const views: LayerView[] = layers.map((l) => {
    const current = l.currentRevId ? revById.get(l.currentRevId) : undefined;
    const reviewed = l.reviewedRevId ? revById.get(l.reviewedRevId) : undefined;
    const mine = findings.filter((f) => f.ownerPr === l.pr && OPEN_FINDING.includes(f.state));
    const blocking = mine.filter((f) => f.severity === 'blocking').length;
    const d = dispatches.find((x) => x.pr === l.pr);
    const samePatch = !!current && !!reviewed && (sameChangeAs(current, reviewed) || (l.state === 'merged' && current.patchId === reviewed.patchId));
    const rebased = samePatch && (current!.headSha !== reviewed!.headSha || current!.baseSha !== reviewed!.baseSha);
    const active = !!d && ACTIVE_DISPATCH.includes(d.state);
    // Reviewed by you or not: something came since words about it were sent.
    const from = reviewed ?? revById.get(sentAt(l.pr, dispatches, findings) ?? 0);
    const cameBack = !!from && !(reviewed ? samePatch : !!current && sameChangeAs(current, from));
    // Reviewed holds only while no finding beyond a nit waits to be sent: one filed after you
    // marked it reviewed takes it back to "changes", and the stack stops counting it as done. A
    // sent one is with whoever fixes it; approving what they pushed settles it.
    const status: LayerStatus =
      l.state !== 'open'
        ? (l.state as LayerStatus)
        : active
          ? 'fixing'
          : cameBack
            ? 'rereview'
            : l.approved && samePatch && !mine.some((f) => f.state === 'open' && f.severity !== 'nit')
              ? 'approved'
              : mine.length
                ? 'changes'
                : 'unreviewed';
    const checks = checksOf(l);
    // Sitting on another open layer of the stack is how a stack is built, not a fault: say so.
    const under = l.baseRef !== s.trunk ? layers.find((x) => x.state === 'open' && x.headRef === l.baseRef) : undefined;
    const first = layers.find((x) => x.pr === firstOpen);
    const lands = (l.ghStack !== null && natives.find((n) => n.number === l.ghStack)?.base) || null;
    const unread = l.needs === 'merging' ? ctx.mergeUnread?.(l.pr) : undefined;
    const blocked =
      l.needs === 'merging'
        ? unread
          ? "Can't read how its merge is going"
          : 'GitHub is merging it'
        : l.needs === 'queued'
          ? 'In the merge queue'
          : l.ghStack !== null && l.needs === 'restack'
            ? `Not on top of ${l.baseRef}: needs a restack`
            : l.mergeable === 'CONFLICTING'
              ? `Conflicts with ${l.baseRef}`
              : undefined;
    const gates: Gate[] =
      l.state !== 'open'
        ? []
        : [
            {
              key: 'reviewed',
              ok: l.approved && samePatch,
              label: 'Reviewed revision is current',
              detail: !reviewed || !l.approved ? 'Not marked reviewed yet' : !samePatch ? 'Changed since your review' : rebased ? 'Rebased since your review, same patch' : undefined,
            },
            { key: 'findings', ok: blocking === 0, label: 'No open blocking findings', detail: blocking ? `${blocking} blocking` : mine.length ? `${mine.length} open, none blocking` : undefined },
            {
              key: 'checks',
              ok: checks.fail === 0 && checks.pending === 0,
              label: 'Checks passed',
              detail: checks.fail ? `Failing: ${checks.failing.join(', ')}` : checks.pending ? `${checks.pending} check${checks.pending === 1 ? '' : 's'} running` : checks.pass ? undefined : 'No checks reported',
            },
            { key: 'mergeable', ok: !l.draft && !blocked, label: l.draft ? 'Draft' : 'Mergeable', detail: l.draft ? 'Mark it ready first' : blocked },
            // A PR in a GitHub stack lands in the stack's base, whatever branch it targets now.
            l.ghStack !== null
              ? { key: 'base', ok: (lands ?? s.trunk) === s.trunk, label: `Lands in ${s.trunk}`, detail: (lands ?? s.trunk) === s.trunk ? undefined : `GitHub's stack #${l.ghStack} lands in ${lands}` }
              : { key: 'base', ok: l.baseRef === s.trunk, label: `Targets ${s.trunk}`, detail: l.baseRef === s.trunk ? undefined : under ? `On ${name(under)}: targets ${s.trunk} once it merges` : `Targets ${l.baseRef}` },
            { key: 'order', ok: firstOpen === l.pr, label: 'Next in merge order', detail: firstOpen === l.pr || !first ? undefined : `${name(first)} merges first` },
          ];
    // A fix that needed no push (a description, a reply) is over once you've settled what it carried.
    // For a fork, whose agent is told to push nothing, it's over as the agent finishes.
    const carried = d ? findings.filter((f) => f.dispatchId === d.id) : [];
    const settled = d?.state === 'no-push' && d.kind !== 'merge' && (fromFork(l) || (carried.length > 0 && carried.every((f) => f.state !== 'sent')));
    const dv: DispatchView | null = d
      ? { id: d.id, pr: d.pr, kind: d.kind, state: settled ? 'settled' : d.state, targetUid: d.targetUid, targetTitle: ownerOf(d.targetUid, d.targetKey)?.title ?? null, targetAgent: ownerOf(d.targetUid, d.targetKey)?.agent ?? null, sentAt: d.sentAt, doneAt: d.doneAt, findings: findings.filter((f) => f.dispatchId === d.id).map((f) => f.id), text: d.text, ...underWay(d) }
      : null;
    return {
      pr: l.pr,
      // A role you or the plan gave wins; else the one the PR's title ends with.
      role: l.role || titleRole(l.title),
      position: l.position,
      title: l.title,
      url: l.url,
      author: l.author,
      state: l.state,
      draft: l.draft,
      headRef: l.headRef,
      baseRef: l.baseRef,
      headSha: l.headSha,
      mergeable: l.mergeable,
      checks,
      needs: l.needs,
      ...(unread ? { mergeUnread: unread } : {}),
      status,
      approved: l.approved,
      samePatch,
      rebased,
      current: revView(current),
      reviewed: revView(reviewed),
      open: mine.length,
      followups: l.pr === firstOpen ? findings.filter((f) => f.state === 'open' && layers.find((x) => x.pr === f.ownerPr)?.state === 'merged').length : 0,
      blocking,
      dispatch: dv,
      gates,
      ownerUid: l.ownerUid,
      ghStack: l.ghStack,
      ghPos: l.ghPos,
    };
  });
  // GitHub merges a PR of its stack with every unmerged PR under it, so those have to be ready too.
  for (const v of views) {
    if (v.state !== 'open' || v.ghStack === null || v.ghPos === null) continue;
    const under = views.filter((x) => x.ghStack === v.ghStack && x.ghPos !== null && x.ghPos < v.ghPos! && (x.state === 'open' || x.state === 'skipped'));
    const ns = natives.find((n) => n.number === v.ghStack);
    const outside = (ns?.prs ?? []).filter((p, i) => i + 1 < v.ghPos! && p.open && !p.merged && !views.some((x) => x.pr === p.number));
    if (!under.length && !outside.length) continue;
    const why = (x: LayerView) => {
      const g = x.gates.find((y) => !y.ok && y.key !== 'order' && y.key !== 'below');
      return x.state === 'skipped' ? 'skipped here' : g ? (g.detail ?? g.label).replace(/^./, (c) => c.toLowerCase()) : null;
    };
    const unready = under.map((x) => ({ x, g: why(x) })).find((u) => u.g);
    const names = under.map((x) => label(x)).join(', ');
    v.gates.splice(v.gates.length - 1, 0, {
      key: 'below',
      ok: !outside.length && !unready,
      label: 'The layers under it can merge',
      detail: outside.length ? `#${outside[0].number} merges with it and isn't in this review` : unready ? `${label(unready.x)} merges with it: ${unready.g}` : `${names} merge${under.length === 1 ? 's' : ''} with it`,
    });
  }
  return {
    id: s.id,
    title: s.title,
    repo: s.repo,
    repoRoot: s.repoRoot,
    trunk: s.trunk,
    mergeMethod: s.mergeMethod,
    methods: ctx.methods,
    source: sourceOf(s),
    ghStack: s.ghStack,
    origin: ownerOf(s.originUid, s.originKey),
    link: linkPlan(views, natives),
    planPath: s.planPath,
    state: s.state,
    syncedAt: s.syncedAt,
    syncError: s.syncError,
    syncing: ctx.syncing,
    owner: ownerOf(s.ownerUid, s.ownerKey),
    layers: views,
    next: firstOpen,
    decisions: decisions.map((d) => ({ id: d.id, text: d.text, fromPr: d.fromPr, at: d.at, ...(saysOf(d.by) === 'owner' ? {} : { from: whoSaid(d.by, sessions) }) })),
  };
}
