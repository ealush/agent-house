// Stack review's client (server/review/api.ts). Types mirror server/review/service.ts.
import type { PatchFile } from './patch.ts';
import { request } from './api.ts';

export type Checks = { pass: number; fail: number; pending: number; failing: string[] };
export type LayerCheckRun = { id: number; name: string; status: string; conclusion: string | null; url: string | null; runId: number | null; failedTests?: string[]; excerpt?: string; flaky?: boolean };
/** An issue or PR a layer points at: one it closes, or one its description names. */
export type PrRef = { number: number; title: string; url: string; state: string; kind: 'issue' | 'pr'; closes: boolean };
export type ThreadComment = { author: string; body: string; url: string; at: string; bot?: boolean };
export type ReviewThread = { id: string; resolved: boolean; outdated: boolean; path: string | null; line: number | null; startLine: number | null; comments: ThreadComment[] };
/** One line of a layer's history: GitHub's timeline and Review's own record, oldest first. */
export type ContextEvent = {
  source: 'github' | 'review';
  at: string;
  kind: 'comment' | 'review' | 'commit' | 'force-push' | 'ready' | 'draft' | 'base' | 'merged' | 'closed' | 'reopened' | 'renamed' | 'mention' | 'revision' | 'finding' | 'dispatch' | 'decision';
  who: string | null;
  bot: boolean;
  text: string;
  body: string;
  url: string | null;
  state: string | null;
  ref: PrRef | null;
};
/** What a layer is beyond its diff; `github` is null when the host couldn't read GitHub. */
export type LayerContext = {
  pr: number;
  url: string;
  github: {
    title: string;
    url: string;
    body: string;
    draft: boolean;
    state: string;
    author: { login: string; avatar: string | null; bot: boolean };
    createdAt: string;
    updatedAt: string;
    labels: { name: string; color: string }[];
    refs: PrRef[];
    decision: string | null;
    reviews: { who: string; state: string; at: string }[];
    commits: number;
    comments: number;
    threads: { total: number; open: number };
    discussions: ReviewThread[];
    earlier: number;
  } | null;
  events: ContextEvent[];
  /** Who the host's gh is signed in as: on their own PR a review can only comment. */
  /** Why GitHub's side couldn't be read just now; github is then the last answer, or null. */
  githubError?: string;
  viewer?: string | null;
};
export type LayerChecksDetail = { head: string; runs: LayerCheckRun[]; passedAbove: { pr: number; role: string } | null };
export type Verdict = { items: { id: number; verdict: 'addressed' | 'partly' | 'not'; evidence: string }[]; unrequested: { title: string; path: string | null; line: number | null }[]; summary: string };
export type RevView = { id: number; baseSha: string; headSha: string; patchId: string; files: number; additions: number; deletions: number; summary: string | null; verdict: Verdict | null };
export type LayerStatus = 'unreviewed' | 'changes' | 'fixing' | 'rereview' | 'approved' | 'merged' | 'closed' | 'skipped';
export type Gate = { key: 'reviewed' | 'findings' | 'checks' | 'mergeable' | 'base' | 'below' | 'order'; ok: boolean; label: string; detail?: string };
export type DispatchView = { id: number; pr: number; kind: string; state: string; targetUid: string; targetTitle: string | null; targetAgent: string | null; sentAt: number; doneAt: number | null; findings: number[]; text: string; phase?: 'queued' | 'delivered' | 'working'; asks?: true };
export type Finding = {
  id: number;
  ownerPr: number;
  foundOnPr: number;
  title: string;
  body: string;
  severity: 'blocking' | 'should' | 'nit';
  state: 'proposed' | 'open' | 'sent' | 'addressed' | 'wontfix' | 'dismissed';
  source: string;
  path: string | null;
  lineStart: number | null;
  lineEnd: number | null;
  ghUrl: string | null;
  ghThread: boolean;
  note: string | null;
  messageId: number | null;
  dispatchId: number | null;
  createdAt: number;
  /** The commit its lines are of (absent from a host before `reviewShownCommit`). */
  head?: string | null;
  /** Who moved it to its state ("you", "reviewer", "github"), when, and at which head. */
  stateBy: string | null;
  stateAt: number;
  stateHead: string | null;
};
export type Layer = {
  pr: number;
  role: string;
  position: number;
  title: string;
  url: string;
  author: string;
  state: string;
  draft: boolean;
  headRef: string;
  baseRef: string;
  headSha: string;
  mergeable: string | null;
  checks: Checks;
  needs: string;
  /** GitHub was asked to merge it and can't be read about it: why. Not that the merge failed. */
  mergeUnread?: string;
  status: LayerStatus;
  approved: boolean;
  samePatch: boolean;
  rebased: boolean;
  current: RevView | null;
  reviewed: RevView | null;
  open: number;
  /** Open findings whose layer already merged; they're fixed on this (the next open) layer. */
  followups: number;
  blocking: number;
  dispatch: DispatchView | null;
  gates: Gate[];
  ownerUid: string | null;
  /** The GitHub stack the PR is in, and its place there (1 at the bottom): GitHub merges it with the PRs under it. */
  ghStack: number | null;
  ghPos: number | null;
};
export type Owner = { uid: string; key: string; title: string; agent: string | null; status: string; live: boolean; branch: string | null } | null;
/** One pull request of a merge you confirm, at the head you were shown. */
export type MergePlanItem = { pr: number; head: string };
export type Stack = {
  id: string;
  title: string;
  repo: string;
  repoRoot: string;
  trunk: string;
  mergeMethod: 'merge' | 'squash' | 'rebase';
  methods: ('merge' | 'squash' | 'rebase')[];
  /** "tree": GitHub's chain under one PR (new ones join); "manual": the PRs you picked, in your order. */
  source: 'tree' | 'manual' | 'native';
  /** The stack on GitHub this one follows (source "native"). */
  ghStack: number | null;
  /** The agent session that made it: its conversation is the why behind the stack. */
  origin: Owner;
  /** Whether its open PRs can become a stack on GitHub (or go on top of one), and if not, why. null: nothing to link. */
  link: { ok: boolean; prs: number[]; onto: number | null; why: string | null } | null;
  planPath: string | null;
  state: string;
  syncedAt: number;
  syncError: string | null;
  syncing: boolean;
  owner: Owner;
  layers: Layer[];
  next: number | null;
  /** `from`: who put it there when it wasn't you: a note, holding nobody. */
  decisions: { id: number; text: string; fromPr: number | null; at: number; from?: string }[];
};
export type StackSummary = {
  id: string;
  title: string;
  repo: string;
  trunk: string;
  state: string;
  source: 'tree' | 'manual' | 'native';
  ghStack: number | null;
  layers: number;
  merged: number;
  needsYou: number;
  next: number | null;
  syncedAt: number;
  spine: { pr: number; role: string; status: LayerStatus }[];
  origin?: Owner;
  owner?: Owner;
  files?: number;
  additions?: number;
  deletions?: number;
  openFindings?: number;
  blockingFindings?: number;
  checks?: Checks;
  readyToMerge?: boolean;
};
export type Candidate = { number: number; title: string; headRefName: string; baseRefName: string; draft: boolean; author: string; additions: number; deletions: number; updatedAt: string; inStack: string | null };
/** A stack on GitHub with open PRs, bottom to top. */
export type CandidateStack = { number: number; base: string; prs: number[] };
export type Candidates = { root: string; repo: string; trunk: string; trees: CandidateTree[]; stacks: { id: string; title: string }[]; native: CandidateStack[] };
export type CandidateTree = { pr: Candidate; children: CandidateTree[] };
/** The stack a session is building (server/review/service.ts SessionStack). */
export type SessionStack = {
  repo: string | null;
  root: string;
  trunk: string;
  source: 'gh-stack' | 'chain' | null;
  branch: string | null;
  ghStack: number | null;
  branches: {
    branch: string;
    current: boolean;
    pr: { number: number; title: string; url: string; state: 'OPEN' | 'MERGED' | 'CLOSED'; draft: boolean; checks: Checks; additions: number; deletions: number } | null;
    layer: { status: LayerStatus; role: string } | null;
  }[];
  review: { id: string; title: string } | null;
  start: { native: number } | { pr: number } | { prs: number[] } | null;
};
export type OwnerSuggestion = { uid: string; key: string; title: string; agent: string | null; status: string; cwd: string; branch: string | null; live: boolean; reason: 'branch' | 'repo'; origin: boolean };
/** What a question to the reviewer points at, besides the layer you're on. Lines carry the diff text you saw. */
export type AskContext = { kind: 'finding'; id: number } | { kind: 'lines'; pr: number; path: string; start: number; end: number; text: string } | { kind: 'file'; pr: number; path: string };
/** Something you're about to ask the reviewer about: what goes to the server, its chip's label, and a key to keep it once. */
export type Attachment = { ctx: AskContext; label: string; key: string };
export const attachKey = (c: AskContext) => (c.kind === 'finding' ? `f${c.id}` : c.kind === 'file' ? `p${c.pr}:${c.path}` : `l${c.pr}:${c.path}:${c.start}-${c.end}`);
/** Whether the agent is at it: its turn on the message began, and it isn't waiting for you. A host that says no more is taken at its word. */
export const atWork = (d: Pick<DispatchView, 'phase' | 'asks'>): boolean => !d.phase || (d.phase === 'working' && !d.asks);

/** Where findings sent to an agent are, in words: by the message itself, and by its state alone from a host that says no more. */
export function sentLine(d: DispatchView, who: string): string {
  const phase = d.phase ?? (d.state === 'working' ? 'working' : 'queued');
  const n = d.findings.length;
  const what = n ? `${n} finding${n > 1 ? 's' : ''}` : 'your message';
  // Its question comes first: until you answer, nothing sent to it moves.
  if (d.asks) return phase === 'queued' ? `${who} needs your answer first · ${what} wait${n > 1 ? '' : 's'}` : `${who} needs your answer · ${what} with it`;
  return `${n ? what : 'Your message'} with ${who} · ${phase === 'queued' ? 'queued' : phase === 'working' ? 'working on it' : 'delivered'}`;
}

/** An attachment as the thread keeps it, with a label for its chip. */
export type SavedContext = { kind: 'finding'; id: number; pr: number; label: string } | { kind: 'lines'; pr: number; path: string; start: number; end: number; label: string } | { kind: 'file'; pr: number; path: string; label: string };
/** A message of the stack's one conversation: the layer it was asked on (null: the whole stack), and what was attached. */
export type ThreadMsg = { role: 'user' | 'assistant'; text: string; at: number; id: number; pr: number | null; context: SavedContext[] };
export type Followup = { title: string; kind: 'session' | 'chat'; text: string };
export type DiffOut = { kind: 'patch' | 'range'; text: string; truncated: boolean; files?: PatchFile[]; from: string; to: string };

const enc = encodeURIComponent;

/** A revision as the host is told which one a page showed: its commit, and the base it was compared with. */
export const shownAt = (rev: RevView | null | undefined): { head?: string; base?: string } => (rev ? { head: rev.headSha, base: rev.baseSha } : {});

/** Review calls on one host (base "" locally, "/h/<host>" through it). */
export function reviewApi(base = '') {
  const r = <T>(method: string, path: string, body?: unknown) => request<T>(method, `${base}/api/review${path}`, body);
  const s = (id: string) => `/stacks/${enc(id)}`;
  const l = (id: string, pr: number) => `${s(id)}/layers/${pr}`;
  return {
    repos: () => r<{ root: string; repo: string; trunk: string }[]>('GET', '/repos'),
    candidates: (root: string) => r<Candidates>('GET', `/candidates?root=${enc(root)}`),
    stacks: () => r<StackSummary[]>('GET', '/stacks'),
    sessionStack: (uid: string) => r<SessionStack>('GET', `/sessions/${enc(uid)}/stack`),
    /** What the session committed, newest first, each on its branch (the app's Commits). */
    sessionCommits: (uid: string) =>
      r<{ since: number; stack: SessionStack; commits: { sha: string; short: string; subject: string; at: number; files: number; additions: number; deletions: number; branch: string }[] }>('GET', `/sessions/${enc(uid)}/commits`),
    openForSession: (uid: string) => r<{ stack: Stack; pr: number | null; created: boolean }>('POST', `/sessions/${enc(uid)}/open`),
    /** Open a pull request for one branch this session committed on, or every such branch, and the review of it. */
    openPulls: (uid: string, branch?: string) => r<{ stack: Stack; pr: number | null; created: boolean }>('POST', `/sessions/${enc(uid)}/pulls`, branch ? { branch } : {}),
    /** A pull request's review from a link to it (`owner/name`, its number): the stack it's in, else a new one from its chain. */
    openPull: (repo: string, pr: number, from?: string) => r<{ stack: Stack; pr: number; created: boolean }>('POST', '/pulls/open', { repo, pr, ...(from ? { from } : {}) }),
    /** Which of these numbers are pull requests in `repo` (`reviewKnownPulls`), at most 50 at a time. */
    knownPulls: (repo: string, numbers: number[]) => r<{ repo: string; pulls: number[] }>('GET', `/pulls/known?repo=${enc(repo)}&n=${numbers.join(',')}`),
    settings: () => r<{ summaryId: string | null }>('GET', '/settings'),
    setSummaryModel: (summaryId: string | null) => r<{ summaryId: string | null }>('PUT', '/settings', { summaryId }),
    /** One PR takes GitHub's chain under it; a list is the PRs you picked, in review order. */
    link: (id: string) => r<Stack>('POST', `${s(id)}/link`),
    create: (root: string, pick: { pr: number } | { prs: number[] } | { native: number }, title?: string, from?: string) => r<Stack>('POST', '/stacks', { root, ...pick, ...(title ? { title } : {}), ...(from ? { from } : {}) }),
    addLayers: (id: string, prs: number[]) => r<Stack>('POST', `${s(id)}/layers`, { prs }),
    removeLayer: (id: string, pr: number) => r<Stack>('DELETE', l(id, pr)),
    stack: (id: string) => r<Stack>('GET', s(id)),
    update: (id: string, patch: { title?: string; planPath?: string | null; mergeMethod?: string; order?: number[]; ownerUid?: string | null; originUid?: string | null; state?: string }) => r<Stack>('PATCH', s(id), patch),
    remove: (id: string) => r('DELETE', s(id)),
    sync: (id: string) => r<Stack>('POST', `${s(id)}/sync`),
    owners: (id: string) => r<OwnerSuggestion[]>('GET', `${s(id)}/owners`),
    plan: (id: string) => r<{ path: string | null; text: string | null }>('GET', `${s(id)}/plan`),
    /** A layer's PR description, as GitHub has it now. */
    description: (id: string, pr: number) => r<{ body: string; url: string }>('GET', `${l(id, pr)}/description`),
    /** Where the page loads a GitHub image from: through ah, which reads it with this host's gh login. */
    imageUrl: (id: string, src: string) => `${base}/api/review${s(id)}/image?src=${enc(src)}`,
    setLayer: (id: string, pr: number, patch: { role?: string; skipped?: boolean; ownerUid?: string | null }) => r<Stack>('PATCH', l(id, pr), patch),
    /** The layer's diff as it was at `rev`, the revision a page shows; "push" is what came after the revision `from`. */
    diff: (id: string, pr: number, mode: 'this' | 'since' | 'cumulative' | 'push', rev?: RevView | null, from?: number, path?: string) => r<DiffOut>('GET', `${l(id, pr)}/diff?${new URLSearchParams({ mode, ...shownAt(rev), ...(from ? { from: String(from) } : {}), ...(path === undefined ? {} : { path }) })}`),
    /** Who opened it, when and why, what was said on it and what happened to it (reviewContext). */
    context: (id: string, pr: number) => r<LayerContext>('GET', `${l(id, pr)}/context`),
    checks: (id: string, pr: number) => r<LayerChecksDetail>('GET', `${l(id, pr)}/checks`),
    rerunChecks: (id: string, pr: number) => r<{ rerun: number[] }>('POST', `${l(id, pr)}/checks/rerun`),
    busy: (id: string, pr: number) => r<{ summarizing: boolean; rechecking: boolean }>('GET', `${l(id, pr)}/busy`),
    summarize: (id: string, pr: number, force = false) => r<{ started: boolean; reason?: string }>('POST', `${l(id, pr)}/summary`, { force }),
    /** `head`: the head you were shown; the host refuses to mark any other reviewed. */
    /** `rev`: the revision you read. The host marks that one or refuses (`layer_moved_on`). */
    approve: (id: string, pr: number, approved: boolean, rev: RevView | null) => r<Stack>('POST', `${l(id, pr)}/approve`, { approved, ...shownAt(rev) }),
    accept: (id: string, pr: number, rev: RevView | null, overrides: Record<number, 'addressed' | 'open'> = {}) => r<Stack>('POST', `${l(id, pr)}/accept`, { overrides, ...shownAt(rev) }),
    importThreads: (id: string, pr: number) => r<{ added: number }>('POST', `${l(id, pr)}/threads`),
    /** A review straight to the PR's author on GitHub (reviewVerdict). */
    githubReview: (id: string, pr: number, body: { event: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'; body: string; findingIds: number[]; head?: string }) =>
      r<{ github: { posted: boolean; url: string | null; inline: number; error: string | null }; stack: Stack }>('POST', `${l(id, pr)}/github-review`, body),
    /** Merge the stack bottom up, to the top or to `upTo`; it stops where a step fails, waits on GitHub, or leaves a restack. */
    /** `heads`: each layer's head as you were shown it; the host merges nothing if one has moved on. */
    /** `plan`: what the dialog listed; the host merges exactly that or refuses (`stack_changed`). `upTo` and `heads` say it to a host from before `reviewMergePlan`. */
    mergeStack: (id: string, body: { method?: string; markReviewed?: boolean; upTo?: number; heads: Record<number, string>; plan: MergePlanItem[] }) =>
      r<{ merged: number[]; restack: number[]; waiting: 'github' | 'queue' | null; stopped: { pr: number; why: string } | null; next: number | null }>('POST', `${s(id)}/merge`, body),
    merge: (id: string, pr: number, opts: boolean | { outOfOrder?: boolean; expectedHead?: string; approveHead?: boolean; plan?: MergePlanItem[] } = false) =>
      r<{ next: number | null; retargeted: number[]; restack: number[]; merged: number[]; waiting: 'github' | 'queue' | null }>('POST', `${l(id, pr)}/merge`, typeof opts === 'boolean' ? { outOfOrder: opts } : opts),
    closeLayer: (id: string, pr: number, body: { comment?: string; removeIfDone?: boolean } = {}) =>
      r<{ stack: Stack | null; removed: boolean }>('POST', `${l(id, pr)}/close`, body),
    retarget: (id: string, pr: number) => r<Stack>('POST', `${l(id, pr)}/retarget`),
    ready: (id: string, pr: number) => r<Stack>('POST', `${l(id, pr)}/ready`),
    /** Every open draft in the stack out of draft on GitHub; `failed` names those GitHub refused. */
    readyAll: (id: string) => r<{ stack: Stack; ready: number[]; failed: { pr: number; why: string }[] }>('POST', `${s(id)}/ready`),
    /** A merge draft (kind 'merge') covers the stack up to `pr`, with `method`. */
    dispatchText: (id: string, pr: number, findings: number[], extra = '', kind?: 'restack' | 'merge', fresh = false, method?: string, rev?: RevView | null) =>
      r<{ text: string }>('GET', `${l(id, pr)}/dispatch?findings=${findings.join(',')}&extra=${enc(extra)}${kind ? `&kind=${kind}` : ''}${fresh ? '&fresh=1' : ''}${method ? `&method=${method}` : ''}&${new URLSearchParams(shownAt(rev))}`),
    /** To a session (`targetUid`), or to a new one started for it (`newSession`). */
    dispatch: (
      id: string,
      pr: number,
      body: {
        findingIds: number[];
        text?: string;
        targetUid?: string;
        newSession?: { preset: string };
        kind?: 'merge';
        comment?: { title: string; body?: string; severity?: string; path?: string | null; lineStart?: number | null; lineEnd?: number | null };
        /** Also post what goes (findings, your own words) on the PR as a review. */
        postToGitHub?: boolean;
        /** Uploads on this host to go with it: the agent gets them, GitHub doesn't. */
        attachments?: string[];
      },
    ) => r<{ dispatch: DispatchView; outcome: string; finding?: Finding; github?: { posted: boolean; url: string | null; inline: number; error: string | null } }>('POST', `${l(id, pr)}/dispatch`, body),
    findings: (id: string, pr?: number) => r<Finding[]>('GET', `${s(id)}/findings${pr ? `?pr=${pr}` : ''}`),
    addFinding: (id: string, body: { ownerPr: number; foundOnPr?: number; title: string; body?: string; severity?: string; path?: string | null; lineStart?: number | null; lineEnd?: number | null; head?: string; base?: string }) =>
      r<Finding>('POST', `${s(id)}/findings`, body),
    updateFinding: (id: string, fid: number, patch: { state?: string; severity?: string; title?: string; body?: string; ownerPr?: number; note?: string | null }) => r<Finding>('PATCH', `${s(id)}/findings/${fid}`, patch),
    deleteFinding: (id: string, fid: number) => r<{ ok: true }>('DELETE', `${s(id)}/findings/${fid}`),
    /** Undo for it: the same finding, by its number. */
    restoreFinding: (id: string, fid: number) => r<Finding>('POST', `${s(id)}/findings/${fid}/restore`),
    resolveThread: (id: string, fid: number, body: string) => r<Finding>('POST', `${s(id)}/findings/${fid}/resolve`, { body }),
    addDecision: (id: string, text: string, fromPr: number | null) => r<Stack>('POST', `${s(id)}/decisions`, { text, fromPr }),
    removeDecision: (id: string, did: number) => r<Stack>('DELETE', `${s(id)}/decisions/${did}`),
    thread: (id: string) => r<{ messages: ThreadMsg[]; findings: Finding[]; subscriptionId: string | null }>('GET', `${s(id)}/chat`),
    pickSubscription: (id: string, subscriptionId: string) => r<{ ok: true }>('PUT', `${s(id)}/chat/subscription`, { id: subscriptionId }),
    ask: (id: string, pr: number | null, text: string, subscriptionId?: string, context: AskContext[] = []) =>
      r<{ asked: ThreadMsg; message: ThreadMsg; followups: Followup[]; findings: Finding[] }>('POST', `${s(id)}/chat`, { text, pr, context, ...(subscriptionId ? { subscriptionId } : {}) }),
    clearThread: (id: string) => r('DELETE', `${s(id)}/chat`),
  };
}

export type ReviewApi = ReturnType<typeof reviewApi>;

export type ReviewRoute = { stack: string | null; pr: number | null; pick: boolean };

/** Where a review link points: the list, picking PRs (for a new stack, or to add to one), a stack, or one layer. */
export function reviewHash(stack?: string | null, pr?: number | null, pick = false): string {
  if (pick) return stack ? `review/${stack}/add` : 'review/new';
  return stack ? (pr ? `review/${stack}/${pr}` : `review/${stack}`) : 'review';
}

export function parseReviewHash(hash: string): ReviewRoute {
  const h = hash.replace(/^#/, '');
  if (h === 'review/new') return { stack: null, pr: null, pick: true };
  const m = h.match(/^review(?:\/([\w-]{4,40})(?:\/(\d+|add))?)?$/);
  return { stack: m?.[1] ?? null, pr: m?.[2] && m[2] !== 'add' ? Number(m[2]) : null, pick: m?.[2] === 'add' };
}

export const STATUS_WORD: Record<LayerStatus, string> = {
  unreviewed: 'To review',
  changes: 'Changes',
  fixing: 'Fixing',
  rereview: 'Re-review',
  approved: 'Reviewed',
  merged: 'Merged',
  closed: 'Closed',
  skipped: 'Skipped',
};

/** Pill class in the shared status vocabulary (web/status.ts): needs you, working, done. */
export const STATUS_PILL: Record<LayerStatus, string> = {
  unreviewed: '',
  changes: 'waiting',
  fixing: 'busy',
  rereview: 'waiting',
  approved: 'attention',
  merged: 'merged',
  closed: 'muted',
  skipped: 'muted',
};

export const layerName = (l: { role: string; pr: number }) => (l.role ? `${l.role}` : `#${l.pr}`);

/** A PR's role tag from the end of its title ("(H0)", "(F3)"), matching server/review/stack.ts. */
export function titleRole(title: string): string {
  return title.match(/\(([A-Z]{1,3}\d{1,3}[a-z]?)\)\s*$/)?.[1] ?? '';
}

/** Parse a GitHub PR URL or `owner/repo#123` shorthand. */
export function parsePullLink(input: string): { repo: string; pr: number } | null {
  const s = input.trim();
  const url = s.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i);
  if (url) return { repo: url[1], pr: Number(url[2]) };
  const ref = s.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/);
  if (ref) return { repo: ref[1], pr: Number(ref[2]) };
  return null;
}

/** A layer's place in the shared status vocabulary: needs you, an agent working, reviewed, merged, waiting its turn. */
export type Tone = 'todo' | 'needs' | 'busy' | 'ready' | 'merged' | 'off';
export function toneOf(status: LayerStatus): Tone {
  if (status === 'changes' || status === 'rereview') return 'needs';
  if (status === 'fixing') return 'busy';
  if (status === 'approved') return 'ready';
  if (status === 'merged') return 'merged';
  if (status === 'skipped' || status === 'closed') return 'off';
  return 'todo';
}
/** A layer's own: with an agent that waits for your answer, it's you it needs. */
export const layerTone = (l: Layer): Tone => (l.status === 'fixing' && l.dispatch?.asks ? 'needs' : toneOf(l.status));
