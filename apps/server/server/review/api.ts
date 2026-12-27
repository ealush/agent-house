// HTTP for stack review, under /api/review. Thin: validation here, behavior in
// service.ts. Every GitHub write and every send to an agent is audited.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { assertOwner, callerTag, HttpError, readJson, send, str } from '../http.ts';

import { KNOWN_PULLS_MAX } from './gh.ts';
import { type AskContext, type MergePlan, type ReviewService, type Shown } from './service.ts';

type Audit = (req: IncomingMessage, event: string, detail?: Record<string, unknown>) => void;

const ID = '([\\w-]{4,40})';
const PR = '(\\d{1,7})';

function int(v: unknown, field: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `invalid ${field}`);
  return n;
}

function opt<T>(v: unknown, fn: (v: unknown) => T): T | undefined {
  return v === undefined ? undefined : fn(v);
}

/** The commit a client showed when you acted on it, and the base it was compared with. */
const shownOf = (v: Record<string, unknown>): Shown => ({ head: opt(v.head, (x) => str(x, 'head', 64)), base: opt(v.base, (x) => str(x, 'base', 64)) });

/** Pull request number → the head it was shown at. */
function headsOf(v: unknown): Record<number, string> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'invalid heads');
  return Object.fromEntries(Object.entries(v).map(([pr, head]) => [int(pr, 'heads'), str(head, 'heads', 64)]));
}

/** The merge as it was confirmed: each pull request that lands, in order, at the head it was shown at. */
function planOf(v: unknown): MergePlan {
  if (!Array.isArray(v) || !v.length || v.length > 200) throw new HttpError(400, 'plan must be a list of the pull requests to merge');
  const plan = v.map((x) => ({ pr: int((x as Record<string, unknown> | null)?.pr, 'plan pr'), head: str((x as Record<string, unknown> | null)?.head, 'plan head', 64) }));
  if (new Set(plan.map((x) => x.pr)).size !== plan.length) throw new HttpError(400, 'plan names a pull request twice');
  return plan;
}

/** What a question attaches: up to 8 findings, diff lines or files. */
function askContext(v: unknown): AskContext[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 8) throw new HttpError(400, 'context must be a list of up to 8');
  return v.map((x): AskContext => {
    const c = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    if (c.kind === 'finding') return { kind: 'finding', id: int(c.id, 'context id') };
    if (c.kind === 'lines') return { kind: 'lines', pr: int(c.pr, 'context pr'), path: str(c.path, 'context path', 500), start: int(c.start, 'context start'), end: int(c.end, 'context end'), text: str(c.text, 'context text', 8000) };
    if (c.kind === 'file') return { kind: 'file', pr: int(c.pr, 'context pr'), path: str(c.path, 'context path', 500) };
    throw new HttpError(400, 'context kind must be finding, lines or file');
  });
}

export async function reviewApi(req: IncomingMessage, res: ServerResponse, url: URL, path: string, svc: ReviewService, audit: Audit): Promise<void> {
  const method = req.method ?? 'GET';
  const route = (verb: string, re: string) => (method === verb ? path.match(new RegExp(`^/api/review${re}$`)) : null);
  let m: RegExpMatchArray | null;
  if (route('GET', '/repos')) return send(res, 200, await svc.repos());

  if (route('GET', '/candidates')) return send(res, 200, await svc.candidates(str(url.searchParams.get('root') ?? '', 'root', 1000)));

  if (route('GET', '/stacks')) return send(res, 200, await svc.list());

  if ((m = route('GET', '/sessions/([\\w-]{1,40})/stack'))) return send(res, 200, await svc.sessionStack(m[1]));

  if ((m = route('GET', '/sessions/([\\w-]{1,40})/commits'))) return send(res, 200, await svc.sessionCommits(m[1]));

  if ((m = route('POST', '/sessions/([\\w-]{1,40})/open'))) {
    const out = await svc.openForSession(m[1]);
    if (out.created) audit(req, 'review.stack', { stack: out.stack.id, repo: out.stack.repo, source: out.stack.source, prs: out.stack.layers.map((l) => l.pr), from: m[1] });
    return send(res, 200, out);
  }

  if ((m = route('POST', '/sessions/([\\w-]{1,40})/pulls'))) {
    const body = await readJson(req);
    const branch = body.branch === undefined || body.branch === null ? undefined : str(body.branch, 'branch', 200);
    const out = await svc.openPulls(m[1], branch);
    audit(req, 'review.pull', { from: m[1], branch: branch ?? null, stack: out.stack.id, created: out.created, pulls: out.pulls.map((p) => ({ branch: p.branch, number: p.number, created: p.created })) });
    return send(res, 200, out);
  }

  if (route('POST', '/pulls/open')) {
    const body = await readJson(req);
    const repo = str(body.repo, 'repo', 200);
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new HttpError(400, 'repo must be owner/name');
    const out = await svc.openPull(repo, int(body.pr, 'pr'), opt(body.from, (x) => str(x, 'from', 80)));
    if (out.created) audit(req, 'review.stack', { stack: out.stack.id, repo: out.stack.repo, source: out.stack.source, prs: out.stack.layers.map((l) => l.pr), link: out.pr });
    return send(res, 200, out);
  }

  // Pull requests a session's words name, one repository's at a time: …?repo=owner/name&n=1,2,3.
  const named = (): [string, number[]] => {
    const repo = str(url.searchParams.get('repo') ?? '', 'repo', 200);
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new HttpError(400, 'repo must be owner/name');
    const raw = (url.searchParams.get('n') ?? '').split(',').filter(Boolean);
    if (!raw.length || raw.length > KNOWN_PULLS_MAX) throw new HttpError(400, `n must list 1 to ${KNOWN_PULLS_MAX} numbers`);
    const numbers = raw.map((x) => int(x, 'n'));
    if (numbers.some((n) => n > 9_999_999)) throw new HttpError(400, 'invalid n');
    return [repo, numbers];
  };
  // Which of them are pull requests there, and how they stand now.
  if (route('GET', '/pulls/known')) return send(res, 200, await svc.knownPulls(...named()));
  if (route('GET', '/pulls/states')) return send(res, 200, await svc.pullStates(...named()));

  if (route('GET', '/settings')) return send(res, 200, await svc.settings());

  if (route('PUT', '/settings')) {
    const body = await readJson(req);
    return send(res, 200, await svc.setSummaryModel(body.summaryId === null ? null : str(body.summaryId, 'summaryId', 40)));
  }

  if (route('POST', '/stacks')) {
    const body = await readJson(req);
    const input = Array.isArray(body.prs) ? { prs: body.prs.slice(0, 61).map((n) => int(n, 'prs')) } : body.native !== undefined ? { native: int(body.native, 'native') } : { pr: int(body.pr, 'pr') };
    const v = await svc.create(str(body.root, 'root', 1000), input, opt(body.title, (x) => str(x, 'title', 120)), opt(body.from, (x) => str(x, 'from', 80)));
    audit(req, 'review.stack', { stack: v.id, repo: v.repo, source: v.source, prs: v.layers.map((l) => l.pr) });
    return send(res, 200, v);
  }

  if ((m = route('GET', `/stacks/${ID}`))) return send(res, 200, await svc.view(m[1]));

  // An image in a PR description or review comment: the page only loads images from ah.
  if ((m = route('GET', `/stacks/${ID}/image`))) {
    const img = await svc.image(m[1], str(url.searchParams.get('src') ?? '', 'src', 2000));
    if (!img) throw new HttpError(404, "that image isn't GitHub's, or can't be read");
    res.writeHead(200, {
      'content-type': img.type,
      'content-length': img.body.length,
      'cache-control': 'private, max-age=86400',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    });
    res.end(img.body);
    return;
  }

  if ((m = route('GET', `/stacks/${ID}/layers/${PR}/description`))) return send(res, 200, await svc.description(m[1], Number(m[2])));
  if ((m = route('GET', `/stacks/${ID}/layers/${PR}/context`))) return send(res, 200, await svc.context(m[1], Number(m[2])));

  if ((m = route('PATCH', `/stacks/${ID}`))) {
    const body = await readJson(req);
    const order = body.order === undefined ? undefined : Array.isArray(body.order) && body.order.length <= 200 ? body.order.map((n) => int(n, 'order')) : (() => { throw new HttpError(400, 'invalid order'); })();
    return send(
      res,
      200,
      await svc.update(m[1], {
        title: opt(body.title, (x) => str(x, 'title', 120)),
        planPath: body.planPath === null ? null : opt(body.planPath, (x) => str(x, 'planPath', 1000)),
        mergeMethod: opt(body.mergeMethod, (x) => str(x, 'mergeMethod', 10)),
        state: opt(body.state, (x) => str(x, 'state', 10)),
        ownerUid: body.ownerUid === null ? null : opt(body.ownerUid, (x) => str(x, 'ownerUid', 80)),
        originUid: body.originUid === null ? null : opt(body.originUid, (x) => str(x, 'originUid', 80)),
        order,
      }),
    );
  }

  if ((m = route('DELETE', `/stacks/${ID}`))) {
    await svc.remove(m[1]);
    audit(req, 'review.remove', { stack: m[1] });
    return send(res, 200, { ok: true });
  }

  if ((m = route('POST', `/stacks/${ID}/link`))) {
    const v = await svc.link(m[1]);
    audit(req, 'review.link', { stack: m[1], ghStack: v.ghStack, prs: v.layers.filter((l) => l.ghStack === v.ghStack).map((l) => l.pr) });
    return send(res, 200, v);
  }

  if ((m = route('POST', `/stacks/${ID}/sync`))) {
    await svc.sync(m[1], true);
    return send(res, 200, await svc.view(m[1]));
  }

  if ((m = route('GET', `/stacks/${ID}/owners`))) return send(res, 200, await svc.ownerSuggestions(m[1]));

  if ((m = route('GET', `/stacks/${ID}/plan`))) return send(res, 200, await svc.plan(m[1]));

  if ((m = route('POST', `/stacks/${ID}/layers`))) {
    const body = await readJson(req);
    if (!Array.isArray(body.prs)) throw new HttpError(400, 'prs required');
    return send(res, 200, await svc.addLayers(m[1], body.prs.slice(0, 61).map((n) => int(n, 'prs'))));
  }

  if ((m = route('DELETE', `/stacks/${ID}/layers/${PR}`))) {
    const v = await svc.removeLayer(m[1], Number(m[2]));
    audit(req, 'review.removeLayer', { stack: m[1], pr: Number(m[2]) });
    return send(res, 200, v);
  }

  if ((m = route('PATCH', `/stacks/${ID}/layers/${PR}`))) {
    const body = await readJson(req);
    return send(
      res,
      200,
      await svc.setLayer(m[1], Number(m[2]), {
        role: opt(body.role, (x) => str(x, 'role', 16)),
        skipped: opt(body.skipped, (x) => x === true),
        ownerUid: body.ownerUid === null ? null : opt(body.ownerUid, (x) => str(x, 'ownerUid', 80)),
      }),
    );
  }

  if ((m = route('GET', `/stacks/${ID}/layers/${PR}/diff`))) {
    const mode = url.searchParams.get('mode');
    return send(res, 200, await svc.layerDiff(m[1], Number(m[2]), mode === 'since' || mode === 'cumulative' || mode === 'push' ? mode : 'this', shownOf(Object.fromEntries(url.searchParams)), opt(url.searchParams.get('from') ?? undefined, (x) => int(x, 'from')), opt(url.searchParams.get('path') ?? undefined, (x) => str(x, 'path', 1000))));
  }

  if ((m = route('GET', `/stacks/${ID}/layers/${PR}/checks`))) return send(res, 200, await svc.layerChecks(m[1], Number(m[2])));

  if ((m = route('POST', `/stacks/${ID}/layers/${PR}/checks/rerun`))) {
    const out = await svc.rerunChecks(m[1], Number(m[2]));
    audit(req, 'review.checks.rerun', { stack: m[1], pr: Number(m[2]), rerun: out.rerun });
    return send(res, 200, out);
  }

  if ((m = route('GET', `/stacks/${ID}/layers/${PR}/busy`))) return send(res, 200, svc.busy(m[1], Number(m[2])));

  if ((m = route('POST', `/stacks/${ID}/layers/${PR}/summary`))) {
    const body = await readJson(req).catch(() => ({}) as Record<string, unknown>);
    return send(res, 200, await svc.summarize(m[1], Number(m[2]), body.force === true));
  }

  if ((m = route('POST', `/stacks/${ID}/layers/${PR}/github-review`))) {
    const body = await readJson(req).catch(() => ({}) as Record<string, unknown>);
    const event = body.event === 'APPROVE' || body.event === 'REQUEST_CHANGES' ? body.event : 'COMMENT';
    // Under your name on GitHub.
    if (event !== 'COMMENT') assertOwner(req, event === 'APPROVE' ? 'approve on GitHub' : 'ask for changes on GitHub');
    const ids = Array.isArray(body.findingIds) ? body.findingIds.filter((x): x is number => Number.isInteger(x)).slice(0, 200) : [];
    const out = await svc.reviewOnGitHub(m[1], Number(m[2]), { by: callerTag(req), event, body: typeof body.body === 'string' ? body.body.slice(0, 20_000) : '', findingIds: ids, head: opt(body.head, (x) => str(x, 'head', 64)) });
    audit(req, 'review.github', { stack: m[1], pr: Number(m[2]), event });
    return send(res, 200, out);
  }

  if ((m = route('POST', `/stacks/${ID}/layers/${PR}/approve`))) {
    assertOwner(req, 'mark a layer reviewed');
    const body = await readJson(req).catch(() => ({}) as Record<string, unknown>);
    const { head, base } = shownOf(body);
    const out = await svc.approve(m[1], Number(m[2]), body.approved !== false, head, base);
    audit(req, 'review.approve', { stack: m[1], pr: Number(m[2]), approved: body.approved !== false });
    return send(res, 200, out);
  }

  if ((m = route('POST', `/stacks/${ID}/layers/${PR}/accept`))) {
    assertOwner(req, 'accept a verdict');
    const body = await readJson(req).catch(() => ({}) as Record<string, unknown>);
    const overrides: Record<number, 'addressed' | 'open'> = {};
    if (body.overrides && typeof body.overrides === 'object') {
      for (const [k, v] of Object.entries(body.overrides as Record<string, unknown>)) if (v === 'addressed' || v === 'open') overrides[int(k, 'finding')] = v;
    }
    const out = await svc.acceptVerdict(m[1], Number(m[2]), overrides, shownOf(body));
    audit(req, 'review.accept', { stack: m[1], pr: Number(m[2]) });
    return send(res, 200, out);
  }

  if ((m = route('POST', `/stacks/${ID}/layers/${PR}/threads`))) return send(res, 200, await svc.importThreads(m[1], Number(m[2])));

  if ((m = route('POST', `/stacks/${ID}/merge`))) {
    assertOwner(req, 'merge');
    const body = await readJson(req);
    const out = await svc.mergeStack(m[1], {
      method: opt(body.method, (x) => str(x, 'method', 10)),
      markReviewed: body.markReviewed === true,
      upTo: body.upTo === undefined || body.upTo === null ? undefined : int(body.upTo, 'upTo'),
      heads: opt(body.heads, headsOf),
      plan: opt(body.plan, planOf),
    });
    audit(req, 'review.merge-stack', { stack: m[1], merged: out.merged, stopped: out.stopped?.pr ?? null, waiting: out.waiting });
    return send(res, 200, out);
  }

  if ((m = route('POST', `/stacks/${ID}/layers/${PR}/merge`))) {
    assertOwner(req, 'merge');
    const body = await readJson(req).catch(() => ({}) as Record<string, unknown>);
    const out = await svc.merge(m[1], Number(m[2]), {
      outOfOrder: body.outOfOrder === true,
      expectedHead: opt(body.expectedHead, (x) => str(x, 'expectedHead', 64)),
      approveHead: body.approveHead === true,
      plan: opt(body.plan, planOf),
    });
    audit(req, 'review.merge', { stack: m[1], pr: Number(m[2]), merged: out.merged, retargeted: out.retargeted, waiting: out.waiting });
    return send(res, 200, out);
  }

  if ((m = route('POST', `/stacks/${ID}/layers/${PR}/close`))) {
    const body = await readJson(req).catch(() => ({}) as Record<string, unknown>);
    const out = await svc.closeLayer(m[1], Number(m[2]), {
      comment: opt(body.comment, (x) => str(x, 'comment', 4000)),
      removeIfDone: body.removeIfDone === true,
    });
    audit(req, 'review.close', { stack: m[1], pr: Number(m[2]), removed: out.removed });
    return send(res, 200, out);
  }

  if ((m = route('POST', `/stacks/${ID}/layers/${PR}/retarget`))) {
    const v = await svc.retargetLayer(m[1], Number(m[2]));
    audit(req, 'review.retarget', { stack: m[1], pr: Number(m[2]), base: v.trunk });
    return send(res, 200, v);
  }

  if ((m = route('POST', `/stacks/${ID}/ready`))) {
    const out = await svc.readyAll(m[1]);
    audit(req, 'review.ready', { stack: m[1], prs: out.ready, failed: out.failed.map((f) => f.pr) });
    return send(res, 200, out);
  }

  if ((m = route('POST', `/stacks/${ID}/layers/${PR}/ready`))) {
    const v = await svc.ready(m[1], Number(m[2]));
    audit(req, 'review.ready', { stack: m[1], pr: Number(m[2]) });
    return send(res, 200, v);
  }

  if ((m = route('GET', `/stacks/${ID}/layers/${PR}/dispatch`))) {
    const ids = (url.searchParams.get('findings') ?? '').split(',').filter(Boolean).slice(0, 50).map((x) => int(x, 'finding'));
    const kind = url.searchParams.get('kind');
    const text =
      kind === 'restack'
        ? await svc.restackText(m[1], Number(m[2]))
        : kind === 'merge'
          ? await svc.mergeText(m[1], (url.searchParams.get('method') ?? 'merge').slice(0, 10), Number(m[2]))
          : await svc.dispatchText(m[1], Number(m[2]), ids, (url.searchParams.get('extra') ?? '').slice(0, 8000), url.searchParams.get('fresh') === '1', shownOf(Object.fromEntries(url.searchParams)));
    return send(res, 200, { text });
  }

  if ((m = route('POST', `/stacks/${ID}/layers/${PR}/dispatch`))) {
    const body = await readJson(req);
    const ids = Array.isArray(body.findingIds) ? body.findingIds.slice(0, 50).map((x) => int(x, 'finding')) : [];
    const fresh = body.newSession && typeof body.newSession === 'object' ? { preset: str((body.newSession as Record<string, unknown>).preset, 'preset', 40) } : undefined;
    const kind = body.kind === 'merge' ? ('merge' as const) : undefined;
    if (kind) assertOwner(req, 'ask a session to merge');
    if (kind && ids.length) throw new HttpError(400, 'a merge request carries no findings');
    const rawComment = body.comment && typeof body.comment === 'object' ? (body.comment as Record<string, unknown>) : undefined;
    const comment = rawComment
      ? {
          title: str(rawComment.title, 'comment title', 140),
          body: opt(rawComment.body, (x) => str(x, 'comment body', 4000)),
          severity: opt(rawComment.severity, (x) => str(x, 'comment severity', 10)),
          path: rawComment.path === undefined || rawComment.path === null ? null : str(rawComment.path, 'comment path', 300),
          lineStart: rawComment.lineStart === undefined || rawComment.lineStart === null ? null : int(rawComment.lineStart, 'comment lineStart'),
          lineEnd: rawComment.lineEnd === undefined || rawComment.lineEnd === null ? null : int(rawComment.lineEnd, 'comment lineEnd'),
        }
      : undefined;
    const text = body.text === undefined && comment ? undefined : str(body.text, 'text', 16_000);
    // Uploads on this host, by path: absolute, one line each, a handful.
    const attachments = Array.isArray(body.attachments)
      ? body.attachments.slice(0, 20).map((x) => {
          const path = str(x, 'attachment', 1000);
          if (!path.startsWith('/') || /[\n\r\0]/.test(path)) throw new HttpError(400, 'an attachment is a path on this host');
          return path;
        })
      : undefined;
    const out = await svc.dispatch(m[1], Number(m[2]), { by: callerTag(req), findingIds: ids, text, targetUid: opt(body.targetUid, (x) => str(x, 'targetUid', 80)), newSession: fresh, kind, comment, postToGitHub: body.postToGitHub === true, attachments, shown: shownOf(body) });
    if (fresh) audit(req, 'session.create', { uid: out.dispatch.targetUid, preset: fresh.preset, for: `review ${m[1]}/${m[2]}` });
    audit(req, 'review.dispatch', { stack: m[1], pr: Number(m[2]), to: out.dispatch.targetUid, findings: ids.length + (comment ? 1 : 0), new: !!fresh, ...(kind ? { kind } : {}), ...(out.github ? { github: out.github.posted ? 'posted' : 'failed' } : {}) });
    return send(res, 200, out);
  }

  if ((m = route('GET', `/stacks/${ID}/findings`))) {
    const pr = url.searchParams.get('pr');
    return send(res, 200, await svc.findings(m[1], pr ? int(pr, 'pr') : undefined));
  }

  if ((m = route('POST', `/stacks/${ID}/findings`))) {
    const body = await readJson(req);
    const line = (k: string) => (body[k] === undefined || body[k] === null ? null : int(body[k], k));
    return send(
      res,
      200,
      await svc.addFinding(m[1], {
        by: callerTag(req),
        ownerPr: int(body.ownerPr, 'ownerPr'),
        foundOnPr: body.foundOnPr === undefined ? undefined : int(body.foundOnPr, 'foundOnPr'),
        title: str(body.title, 'title', 140),
        body: opt(body.body, (x) => str(x, 'body', 4000)),
        severity: opt(body.severity, (x) => str(x, 'severity', 10)),
        path: body.path === undefined || body.path === null ? null : str(body.path, 'path', 300),
        lineStart: line('lineStart'),
        lineEnd: line('lineEnd'),
        shown: shownOf(body),
      }),
    );
  }

  if ((m = route('PATCH', `/stacks/${ID}/findings/(\\d{1,9})`))) {
    const body = await readJson(req);
    return send(
      res,
      200,
      await svc.updateFinding(m[1], Number(m[2]), {
        by: callerTag(req),
        state: opt(body.state, (x) => str(x, 'state', 12)),
        severity: opt(body.severity, (x) => str(x, 'severity', 10)),
        title: opt(body.title, (x) => str(x, 'title', 140)),
        body: opt(body.body, (x) => str(x, 'body', 4000)),
        ownerPr: opt(body.ownerPr, (x) => int(x, 'ownerPr')),
        note: body.note === null ? null : opt(body.note, (x) => str(x, 'note', 1000)),
      }),
    );
  }

  if ((m = route('DELETE', `/stacks/${ID}/findings/(\\d{1,9})`))) {
    await svc.deleteFinding(m[1], Number(m[2]));
    return send(res, 200, { ok: true });
  }

  if ((m = route('POST', `/stacks/${ID}/findings/(\\d{1,9})/restore`))) {
    return send(res, 200, await svc.restoreFinding(m[1], Number(m[2])));
  }

  if ((m = route('POST', `/stacks/${ID}/findings/(\\d{1,9})/resolve`))) {
    const body = await readJson(req).catch(() => ({}) as Record<string, unknown>);
    const out = await svc.resolveThread(m[1], Number(m[2]), body.body === undefined ? '' : str(body.body, 'body', 4000));
    audit(req, 'review.resolve', { stack: m[1], finding: Number(m[2]) });
    return send(res, 200, out);
  }

  if ((m = route('POST', `/stacks/${ID}/decisions`))) {
    const body = await readJson(req);
    return send(res, 200, await svc.addDecision(m[1], str(body.text, 'text', 500), body.fromPr === undefined || body.fromPr === null ? null : int(body.fromPr, 'fromPr'), callerTag(req)));
  }

  if ((m = route('DELETE', `/stacks/${ID}/decisions/(\\d{1,9})`))) return send(res, 200, await svc.removeDecision(m[1], Number(m[2]), callerTag(req)));

  // The stack's one conversation with the reviewer. `pr` on a question is the layer you're on.
  if ((m = route('GET', `/stacks/${ID}/chat`))) return send(res, 200, await svc.thread(m[1]));

  if ((m = route('POST', `/stacks/${ID}/chat`))) {
    const body = await readJson(req);
    const text = str(body.text, 'text', 8000).trim();
    if (!text) throw new HttpError(400, 'text required');
    const pr = body.pr === undefined || body.pr === null ? null : int(body.pr, 'pr');
    return send(res, 200, await svc.ask(m[1], pr, text, opt(body.subscriptionId, (x) => str(x, 'subscriptionId', 40)), askContext(body.context)));
  }

  if ((m = route('PUT', `/stacks/${ID}/chat/subscription`))) {
    const body = await readJson(req);
    await svc.pickThread(m[1], str(body.id, 'id', 40));
    return send(res, 200, { ok: true });
  }

  if ((m = route('DELETE', `/stacks/${ID}/chat`))) {
    await svc.clearThread(m[1]);
    return send(res, 200, { ok: true });
  }
  throw new HttpError(404, 'not found');
}
